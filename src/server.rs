use crate::{autobrr, config::{Config, Preferences}, db::{Database, RunFilter}, engine::run_management_cycle, util::now_unix};
use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::Body,
    extract::{Path, Query, State},
    http::{Response, StatusCode, HeaderValue, header::{CACHE_CONTROL, CONTENT_TYPE, SET_COOKIE}},
    middleware::{self, Next},
    response::{IntoResponse, Redirect},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::BTreeMap, path::PathBuf, sync::Arc, time::{Duration, Instant}};
use tokio::{
    net::TcpListener,
    sync::{Mutex, Semaphore, watch},
    task,
    time::sleep,
};
use tower_http::{services::ServeDir, trace::TraceLayer};

#[derive(Clone, Serialize)]
struct RunStatus {
    can_run: bool,
    running: bool,
    started_at: Option<u64>,
    finished_at: Option<u64>,
    completed_cycles: u64,
    last_error: Option<String>,
}

#[derive(Clone)]
struct AppState {
    config: Arc<Mutex<Config>>,
    config_path: PathBuf,
    database: Database,
    schedule: watch::Sender<u64>,
    // A single permit protects qBittorrent / SQLite against overlapping manual and timed runs.
    runner: Arc<Semaphore>,
    status: Arc<Mutex<RunStatus>>,
    startup_connections: watch::Sender<BTreeMap<String, serde_json::Value>>,
    auth: Option<Arc<crate::auth::AuthRuntime>>,
    oidc_flows: Arc<Mutex<std::collections::HashMap<String, crate::auth::OidcFlow>>>,
}

pub(crate) async fn run(config: Config, config_path: PathBuf, database: Database) -> Result<()> {
    // Authentication policy and provider configuration belong to config.toml.
    // Drop the legacy Settings override so it cannot silently shadow that file.
    database.clear_auth_config()?;
    let (auth, initial_credentials) = crate::auth::AuthRuntime::load(&config.auth, &database)?;
    if let Some((username, password)) = initial_credentials {
        tracing::warn!(
            username = %username,
            password = %password,
            "Generated initial Graine administrator credentials. This password is logged only once; change it after signing in."
        );
    }
    let auth = auth.map(Arc::new);
    let can_run = config.apply || config.fixture_path.is_some();
    let interval_seconds = config.interval_seconds;
    let (schedule, mut schedule_changes) = watch::channel(interval_seconds);
    let state = AppState {
        config: Arc::new(Mutex::new(config.clone())),
        config_path,
        database,
        schedule,
        runner: Arc::new(Semaphore::new(1)),
        startup_connections: watch::channel(BTreeMap::new()).0,
        auth,
        oidc_flows: Arc::new(Mutex::new(std::collections::HashMap::new())),
        status: Arc::new(Mutex::new(RunStatus {
            can_run,
            running: false,
            started_at: None,
            finished_at: None,
            completed_cycles: 0,
            last_error: None,
        })),
    };

    let listen = &config.listen;
    let listener = TcpListener::bind(listen)
        .await
        .with_context(|| format!("cannot bind Axum server to {listen}"))?;

    let protected_api = Router::new()
        .route("/api/dashboard", get(dashboard))
        .route("/api/run/status", get(run_status))
        .route("/api/run", post(manual_run))
        .route("/api/runs", get(run_history))
        .route("/api/autobrr", get(autobrr_data))
        .route("/api/trackers", get(trackers).post(set_tracker_alias))
        .route("/api/settings", get(settings).post(set_settings))
        .route("/api/auth/password", post(auth_change_password))
        .route("/api/auth/mode", post(auth_update_mode))
        .route("/api/auth/oidc", post(auth_update_oidc))
        .route("/api/integrations/{name}", post(integration))
        .route("/api/integrations/status/{name}", get(startup_connection))
        .route("/api/qbittorrent/test", post(test_qbittorrent))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_auth))
        .with_state(state.clone());

    let public_api = Router::new()
        .route("/api/health", get(health))
        .route("/api/auth/status", get(auth_status))
        .route("/api/auth/login", post(auth_login))
        .route("/api/auth/logout", post(auth_logout))
        .route("/auth/oidc/start", get(oidc_start))
        .route("/auth/oidc/callback", get(oidc_callback))
        .route("/api/webhooks/autobrr", post(autobrr_hook))
        .route("/api/webhooks/{origin}", post(arr_hook))
        .route("/", get(frontend_index))
        .with_state(state.clone());

    let api = public_api.merge(protected_api);

    let index_file = config.web_dir.join("index.html");
    let static_files = ServeDir::new(&config.web_dir)
        .not_found_service(tower_http::services::ServeFile::new(index_file));
    let app = api
        .fallback_service(static_files)
        .layer(TraceLayer::new_for_http());

    for name in ["qbittorrent", "autobrr", "sonarr", "radarr"] {
        let config = config.clone();
        let database = state.database.clone();
        let status = state.startup_connections.clone();
        task::spawn(async move {
            let result = task::spawn_blocking(move || check_startup_connection(&config, &database, name)).await;
            let value = match result {
                Ok(Ok(Some(report))) => json!({"state":"ok", "report":report}),
                Ok(Ok(None)) => json!({"state":"unconfigured"}),
                Ok(Err(error)) => json!({"state":"error", "error":format!("{error:#}")}),
                Err(_) => json!({"state":"error", "error":"Connection check failed"}),
            };
            status.send_modify(|results| { results.entry(name.to_owned()).or_insert(value); });
        });
    }

    {
        let worker = state.clone();
        task::spawn(async move {
            let should_apply = {
                let cfg = worker.config.lock().await;
                cfg.apply && cfg.fixture_path.is_none()
            };
            if should_apply {
                let permit = worker.runner.clone().acquire_owned().await.expect("runner closed");
                let config = worker.config.lock().await.clone();
                let database = worker.database.clone();
                let _ = task::spawn_blocking(move || {
                    for name in crate::integrations::SERVICES {
                        if crate::integrations::service(&config, name)
                            .is_some_and(|service| !service.address.is_empty())
                            && let Err(error) = crate::integrations::execute(
                                &config,
                                &database,
                                name,
                                None,
                                crate::integrations::Operation::Connect,
                            )
                        {
                            tracing::warn!(service = name, error = ?error, "integration setup failed");
                        }
                    }
                }).await;
                drop(permit);
                start_cycle(&worker, "scheduled").await;
            }
            loop {
                let seconds = *schedule_changes.borrow_and_update();
                tokio::select! {
                    _ = sleep(Duration::from_secs(seconds)) => {
                        if { let cfg = worker.config.lock().await; cfg.apply && cfg.fixture_path.is_none() } && !start_cycle(&worker, "scheduled").await {
                            tracing::info!("scheduled management cycle skipped: already running");
                        }
                    }
                    changed = schedule_changes.changed() => {
                        if changed.is_err() { break; }
                    }
                }
            }
        });
    }

    tracing::info!(
        address = %listener.local_addr()?,
        interval_seconds,
        database = %config.database_path.display(),
        "graine web server started"
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .context("Axum server failed")?;
    Ok(())
}

// Returns false without starting another run if one is already in progress.
async fn start_cycle(state: &AppState, trigger: &'static str) -> bool {
    let Ok(permit) = state.runner.clone().try_acquire_owned() else {
        return false;
    };
    {
        let config = state.config.lock().await;
        if !config.apply && config.fixture_path.is_none() { return false; }
        let mut status = state.status.lock().await;
        status.running = true;
        status.started_at = Some(now_unix());
        status.last_error = None;
    }

    let state = state.clone();
    task::spawn(async move {
        let config = state.config.lock().await.clone();
        let database = state.database.clone();
        let result = task::spawn_blocking(move || {
            let mode = if config.fixture_path.is_some() { "fixture" }
                else if !config.apply { "dry" } else { "live" };
            let started = Instant::now();
            let record_id = database.begin_management_run(trigger, mode, now_unix())?;
            let outcome = (|| {
                let password = if config.fixture_path.is_some() {
                    None
                } else {
                    Some(crate::load_password(&config, &database)?)
                };
                run_management_cycle(&config, &database, password.as_deref())
            })();
            if let Err(error) = database.finish_management_run(
                record_id, started.elapsed().as_millis() as u64, &outcome,
            ) {
                tracing::error!(error = %error, "cannot record management cycle result");
            }
            outcome
        }).await;

        let mut status = state.status.lock().await;
        status.running = false;
        status.finished_at = Some(now_unix());
        status.completed_cycles += 1;
        match result {
            Ok(Ok(data)) => {
                tracing::info!(timestamp = data.generated_at, mode = %data.run.mode,
                    result = %data.run.result, "management cycle finished");
            }
            Ok(Err(error)) => {
                tracing::error!(error = ?error, "management cycle failed");
                status.last_error = Some("Management cycle failed; check server logs".into());
            }
            Err(error) => {
                tracing::error!(error = %error, "management worker task failed");
                status.last_error = Some("Management worker failed; check server logs".into());
            }
        }
        drop(status);
        drop(permit);
    });
    true
}

// Manual runs use the same single-worker guard as scheduled executions.
// Deploy behind a trusted network or reverse proxy: this endpoint can trigger evictions.
async fn manual_run(State(state): State<AppState>) -> impl IntoResponse {
    if !state.status.lock().await.can_run {
        return (StatusCode::FORBIDDEN, Json(json!({"error": "Management disabled"}))).into_response();
    }
    if !start_cycle(&state, "manual").await {
        return (StatusCode::CONFLICT, Json(json!({"error": "management already running"}))).into_response();
    }
    (StatusCode::ACCEPTED, Json(json!({"status": "started"}))).into_response()
}

async fn run_status(State(state): State<AppState>) -> impl IntoResponse {
    let status = state.status.lock().await.clone();
    ([(CACHE_CONTROL, "no-store")], Json(status))
}


#[derive(Deserialize)]
struct RunsQuery {
    before: Option<i64>,
    limit: Option<usize>,
    filter: Option<RunFilter>,
    search: Option<String>,
}

async fn run_history(
    State(state): State<AppState>, Query(query): Query<RunsQuery>,
) -> impl IntoResponse {
    let limit = query.limit.unwrap_or(30).clamp(1, 100);
    let search = query.search.unwrap_or_default().trim().chars().take(200).collect::<String>();
    let config = state.config.lock().await.clone();
    match task::spawn_blocking(move || {
        let mut runs = state.database.list_management_runs(query.before, limit, query.filter.unwrap_or(RunFilter::Activity), &search)?;
        let cfg = state.database.display_config(&config)?;
        let analytics = state.database.load_analytics()?;
        let public_hosts = crate::analytics::public_only_hosts(&analytics, &state.database.load_activity()?);
        let display = crate::dashboard::TrackerDisplay::new(&cfg, &analytics, &public_hosts);
        for run in &mut runs { if let Some(batch) = &mut run.deletion_batch { display.deletion(batch); } }
        Ok::<_, anyhow::Error>(runs)
    }).await {
        Ok(Ok(runs)) => (StatusCode::OK, Json(json!(runs))).into_response(),
        Ok(Err(error)) => {
            tracing::error!(error = %error, "cannot load management history");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "cannot load execution history" }))).into_response()
        }
        Err(error) => {
            tracing::error!(error = %error, "history task failed");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "execution history task failed" }))).into_response()
        }
    }
}

async fn frontend_index(State(state): State<AppState>) -> Response<Body> {
    let config = state.config.lock().await.clone();
    let index_path = config.web_dir.join("index.html");
    let index = match std::fs::read_to_string(&index_path) {
        Ok(index) => index,
        Err(error) => {
            tracing::error!(path = %index_path.display(), error = %error, "cannot read frontend index");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    let theme = serde_json::to_string(&config.theme).expect("theme is serializable");
    let palette = serde_json::to_string(&config.palette).expect("palette is serializable");
    let script = format!(
        r#"<script>
            (() => {{
                const theme = {theme};
                const palette = {palette};
                const dark = theme === "dark" ||
                    (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
                const root = document.documentElement;
                root.classList.toggle("dark", dark);
                root.dataset.palette = palette;
            }})();
        </script>"#
    );
    let html = index.replacen("<head>", &format!("<head>{script}"), 1);
    let mut response = html.into_response();
    response.headers_mut().insert(CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok" }))
}

// The dashboard endpoint rebuilds periods to apply current tracker labels. Keep deletion
// markers from the last management cycle, since analytics itself retains historical torrents.
fn preserve_deleted_flags(rebuilt: &mut serde_json::Value, saved: &serde_json::Value) {
    let (Some(rebuilt_periods), Some(saved_periods)) =
        (rebuilt.as_object_mut(), saved.as_object())
    else {
        return;
    };

    for (period_name, rebuilt_period) in rebuilt_periods {
        let deleted_hashes: std::collections::HashSet<&str> = saved_periods
            .get(period_name)
            .and_then(|period| period.get("torrents"))
            .and_then(serde_json::Value::as_array)
            .into_iter()
            .flatten()
            .filter(|torrent| torrent.get("is_deleted").and_then(serde_json::Value::as_bool) == Some(true))
            .filter_map(|torrent| torrent.get("hash").and_then(serde_json::Value::as_str))
            .collect();

        if deleted_hashes.is_empty() {
            continue;
        }

        if let Some(torrents) = rebuilt_period
            .get_mut("torrents")
            .and_then(serde_json::Value::as_array_mut)
        {
            for torrent in torrents {
                if torrent
                    .get("hash")
                    .and_then(serde_json::Value::as_str)
                    .is_some_and(|hash| deleted_hashes.contains(hash))
                {
                    torrent["is_deleted"] = json!(true);
                }
            }
        }
    }
}

async fn require_auth(
    State(state): State<AppState>,
    request: axum::http::Request<Body>,
    next: Next,
) -> Response<Body> {
    if state.auth.as_ref().is_some_and(|auth| !auth.authenticated(request.headers())) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "authentication_required" })),
        ).into_response();
    }
    next.run(request).await
}

async fn auth_status(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
) -> impl IntoResponse {
    let config = state.config.lock().await.clone();
    let auth = state.auth.as_ref();
    (
        [(CACHE_CONTROL, "no-store")],
        Json(json!({
            "enabled": auth.is_some_and(|auth| auth.mode() != crate::auth::AuthMode::None),
            "authenticated": auth.is_none_or(|auth| auth.authenticated(&headers)),
            "mode": auth.map(|auth| auth.mode().as_str()).unwrap_or("none"),
            "local_enabled": auth.is_some_and(|auth| auth.local_enabled()),
            "oidc_enabled": auth.is_some_and(|auth| auth.oidc_enabled()),
            "oidc_auto_redirect": auth.is_some_and(|auth| auth.oidc_auto_redirect()),
            "theme": config.theme,
            "palette": config.palette,
        })),
    )
}

#[derive(Deserialize)]
struct AuthLoginInput {
    username: String,
    password: String,
}

async fn auth_login(
    State(state): State<AppState>,
    Json(input): Json<AuthLoginInput>,
) -> Response<Body> {
    let Some(auth) = &state.auth else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !auth.local_login_valid(&input.username, &input.password) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "invalid_credentials" })),
        ).into_response();
    }

    match auth.session_cookie(&input.username, &input.username, crate::auth::AuthMode::Local) {
        Ok(cookie) => {
            let mut response = StatusCode::NO_CONTENT.into_response();
            match HeaderValue::from_str(&cookie) {
                Ok(value) => {
                    response.headers_mut().insert(SET_COOKIE, value);
                    response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
                    response
                }
                Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
            }
        }
        Err(error) => {
            tracing::error!(error = ?error, "cannot create local authentication session");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

#[derive(Deserialize)]
struct AuthModeInput {
    mode: crate::auth::AuthMode,
}

async fn auth_update_mode(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Json(input): Json<AuthModeInput>,
) -> Response<Body> {
    let Some(auth) = state.auth.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let current_identity = auth.session_identity(&headers);
    if let Err(error) = auth.set_mode(&state.database, input.mode) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": error.to_string() }))).into_response();
    }
    state.oidc_flows.lock().await.clear();

    let authenticated = input.mode == crate::auth::AuthMode::None || current_identity.is_some();
    let mut response = Json(json!({
        "enabled": input.mode != crate::auth::AuthMode::None,
        "mode": auth.mode().as_str(),
        "authenticated": authenticated,
        "local_enabled": auth.local_enabled(),
        "oidc_enabled": auth.oidc_enabled(),
        "oidc_auto_redirect": auth.oidc_auto_redirect(),
    })).into_response();

    let session_cookie = if input.mode == crate::auth::AuthMode::None {
        Some(auth.clear_session_cookie())
    } else if let Some((username, subject)) = current_identity {
        match auth.session_cookie(&username, &subject, input.mode) {
            Ok(cookie) => Some(cookie),
            Err(error) => {
                tracing::error!(error = ?error, "cannot renew authentication session after changing method");
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
        }
    } else {
        Some(auth.clear_session_cookie())
    };
    if let Some(cookie) = session_cookie
        && let Ok(value) = HeaderValue::from_str(&cookie)
    {
        response.headers_mut().append(SET_COOKIE, value);
    }
    if let Ok(value) = HeaderValue::from_str(&auth.clear_oidc_state_cookie()) {
        response.headers_mut().append(SET_COOKIE, value);
    }
    response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn auth_logout(State(state): State<AppState>) -> Response<Body> {
    let mut response = StatusCode::NO_CONTENT.into_response();
    if let Some(auth) = &state.auth
        && let Ok(value) = HeaderValue::from_str(&auth.clear_session_cookie())
    {
        response.headers_mut().insert(SET_COOKIE, value);
    }
    response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[derive(Deserialize)]
struct ChangePasswordInput {
    current_password: String,
    new_password: String,
}

async fn auth_change_password(
    State(state): State<AppState>,
    Json(input): Json<ChangePasswordInput>,
) -> Response<Body> {
    let Some(auth) = state.auth.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(username) = auth.local_username() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !auth.local_login_valid(&username, &input.current_password) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "invalid_current_password" })),
        ).into_response();
    }
    if input.new_password.len() < 12 {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "password_too_short" })),
        ).into_response();
    }
    if input.new_password.contains(['\r', '\n']) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "password_contains_line_breaks" })),
        ).into_response();
    }

    let database = state.database.clone();
    let result = task::spawn_blocking(move || {
        auth.change_local_password(&database, &input.new_password)
    }).await;
    match result {
        Ok(Ok(())) => (
            StatusCode::NO_CONTENT,
            [(CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        ).into_response(),
        Ok(Err(error)) => {
            tracing::error!(error = ?error, "cannot change local authentication password");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
        Err(error) => {
            tracing::error!(error = %error, "password change task failed");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OidcSettingsInput {
    enabled: bool,
    #[serde(default)]
    issuer_url: String,
    #[serde(default)]
    client_id: String,
    #[serde(default)]
    client_secret: String,
    #[serde(default)]
    redirect_url: String,
    #[serde(default)]
    auto_redirect: bool,
    #[serde(default)]
    allowed_subjects: Vec<String>,
}

async fn auth_update_oidc(
    State(state): State<AppState>,
    Json(input): Json<OidcSettingsInput>,
) -> Response<Body> {
    let Some(auth) = state.auth.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if state.config.lock().await.fixture_path.is_some() {
        return StatusCode::FORBIDDEN.into_response();
    }

    let settings = if input.enabled {
        let settings = crate::auth::OidcSettings {
            issuer_url: input.issuer_url.trim().to_owned(),
            client_id: input.client_id.trim().to_owned(),
            redirect_url: input.redirect_url.trim().to_owned(),
            auto_redirect: input.auto_redirect,
            allowed_subjects: input.allowed_subjects.into_iter()
                .map(|subject| subject.trim().to_owned())
                .filter(|subject| !subject.is_empty())
                .collect(),
        };
        if let Err(error) = settings.validate() {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": error }))).into_response();
        }
        if input.client_secret.trim().is_empty() && !auth.oidc_secret_set() {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "OIDC client secret is required" }))).into_response();
        }
        Some(settings)
    } else {
        None
    };
    let secret = (!input.client_secret.trim().is_empty()).then(|| input.client_secret.trim().to_owned());
    let database = state.database.clone();
    match task::spawn_blocking(move || auth.configure_oidc(&database, settings, secret)).await {
        Ok(Ok(())) => {
            state.oidc_flows.lock().await.clear();
            (
                StatusCode::NO_CONTENT,
                [(CACHE_CONTROL, HeaderValue::from_static("no-store"))],
            ).into_response()
        }
        Ok(Err(error)) => {
            tracing::error!(error = ?error, "cannot save OIDC settings");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "Could not save OIDC settings" }))).into_response()
        }
        Err(error) => {
            tracing::error!(error = %error, "OIDC settings task failed");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

#[derive(Deserialize)]
struct OidcStartQuery {
    prompt: Option<String>,
}

async fn oidc_start(
    State(state): State<AppState>,
    Query(query): Query<OidcStartQuery>,
) -> Response<Body> {
    let Some(auth) = state.auth.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !auth.oidc_enabled() {
        return StatusCode::NOT_FOUND.into_response();
    }
    let prompt_none = match query.prompt.as_deref() {
        Some("none") => true,
        None | Some("login") => false,
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };

    let worker_auth = auth.clone();
    let result = task::spawn_blocking(move || worker_auth.begin_oidc(prompt_none)).await;
    let (url, flow) = match result {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => {
            tracing::warn!(error = ?error, "cannot start OIDC login");
            return oidc_login_error(&auth);
        }
        Err(error) => {
            tracing::error!(error = %error, "OIDC start task failed");
            return oidc_login_error(&auth);
        }
    };

    let state_value = flow.state().to_owned();
    let cookie = auth.oidc_state_cookie(&state_value);
    let mut flows = state.oidc_flows.lock().await;
    let now = crate::util::now_unix();
    flows.retain(|_, flow| now.saturating_sub(flow.created_at()) <= 600);
    while flows.len() >= 64 {
        let oldest = flows.iter()
            .min_by_key(|(_, flow)| flow.created_at())
            .map(|(state, _)| state.clone());
        if let Some(oldest) = oldest {
            flows.remove(&oldest);
        } else {
            break;
        }
    }
    flows.insert(state_value, flow);
    drop(flows);

    let mut response = Redirect::temporary(&url).into_response();
    match HeaderValue::from_str(&cookie) {
        Ok(value) => {
            response.headers_mut().insert(SET_COOKIE, value);
            response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response
        }
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct OidcCallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

async fn oidc_callback(
    State(state): State<AppState>,
    headers: axum::http::HeaderMap,
    Query(query): Query<OidcCallbackQuery>,
) -> Response<Body> {
    let Some(auth) = state.auth.clone() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !auth.oidc_enabled() {
        return StatusCode::NOT_FOUND.into_response();
    }

    let state_cookie = auth.oidc_state_from_headers(&headers);
    let Some(state_value) = query.state else {
        return oidc_login_error(&auth);
    };
    if state_cookie.as_deref() != Some(state_value.as_str()) {
        return oidc_login_error(&auth);
    }
    let flow = state.oidc_flows.lock().await.remove(&state_value);
    let Some(flow) = flow else {
        return oidc_login_error(&auth);
    };
    if query.error.is_some() {
        return oidc_login_error(&auth);
    }
    let Some(code) = query.code else {
        return oidc_login_error(&auth);
    };

    let worker_auth = auth.clone();
    let result = task::spawn_blocking(move || worker_auth.complete_oidc(flow, &code)).await;
    match result {
        Ok(Ok((username, subject))) => {
            match auth.session_cookie(&username, &subject, crate::auth::AuthMode::Oidc) {
                Ok(cookie) => {
                    let mut response = Redirect::to("/").into_response();
                    if let Ok(value) = HeaderValue::from_str(&cookie) {
                        response.headers_mut().append(SET_COOKIE, value);
                    } else {
                        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                    }
                    if let Ok(value) = HeaderValue::from_str(&auth.clear_oidc_state_cookie()) {
                        response.headers_mut().append(SET_COOKIE, value);
                    }
                    response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
                    response
                }
                Err(error) => {
                    tracing::error!(error = ?error, "cannot create OIDC authentication session");
                    oidc_login_error(&auth)
                }
            }
        }
        Ok(Err(error)) => {
            tracing::warn!(error = ?error, "OIDC login failed");
            oidc_login_error(&auth)
        }
        Err(error) => {
            tracing::error!(error = %error, "OIDC callback task failed");
            oidc_login_error(&auth)
        }
    }
}

fn oidc_login_error(auth: &crate::auth::AuthRuntime) -> Response<Body> {
    let mut response = Redirect::to("/?login=1&auth_error=1").into_response();
    if let Ok(value) = HeaderValue::from_str(&auth.clear_oidc_state_cookie()) {
        response.headers_mut().insert(SET_COOKIE, value);
    }
    response.headers_mut().insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn dashboard(State(state): State<AppState>) -> Response<Body> {
    let config = state.config.lock().await.clone();
    match task::spawn_blocking(move || -> Result<Option<String>> {
        let Some(input) = state.database.dashboard_inputs(&config)? else { return Ok(None); };
        let mut payload: serde_json::Value = serde_json::from_str(&input.payload)?;
        let cfg = input.config;
        let analytics = input.analytics;
        let events = input.events;
        let public_hosts = crate::analytics::public_only_hosts(&analytics, &events);
        let display = crate::dashboard::TrackerDisplay::new(&cfg, &analytics, &public_hosts);
        let preview = matches!(payload.pointer("/run/mode").and_then(|v| v.as_str()), Some("dry" | "fixture"));
        if !preview && !analytics.torrents.is_empty() {
            let timestamp = payload["generated_at"].as_u64().unwrap_or_else(now_unix);
            let now = analytics.torrents.values().map(|t| t.last_seen_at).max().unwrap_or(timestamp).max(timestamp);
            let mut periods = serde_json::to_value(crate::analytics::build_periods(
                &analytics,
                &events,
                &[],
                &input.acquisitions,
                now,
                &|host| display.label(host),
            ))?;
            preserve_deleted_flags(&mut periods, &payload["periods"]);
            payload["periods"] = periods;
        } else {
            display.periods(&mut payload);
        }
        // Older snapshots predate per-torrent hover details.
        if payload.get("torrent_hosts").is_none() {
            payload["torrent_hosts"] = serde_json::to_value(crate::dashboard::torrent_hosts(&analytics))?;
        }
        display.ranking(&mut payload);
        crate::dashboard::add_freeleech_metadata(&mut payload, &input.acquisitions);
        Ok(Some(serde_json::to_string(&payload)?))
    }).await {
        Ok(Ok(Some(payload))) => Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_TYPE, "application/json; charset=utf-8")
            .header(CACHE_CONTROL, "no-store")
            .body(Body::from(payload))
            .expect("static response headers are valid"),
        Ok(Ok(None)) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": "dashboard data is not available until the first successful management run" })),
        ).into_response(),
        Ok(Err(error)) => {
            tracing::error!(error = %error, "cannot read dashboard data");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "cannot read dashboard data" }))).into_response()
        }
        Err(error) => {
            tracing::error!(error = %error, "dashboard database task failed");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": "dashboard database task failed" }))).into_response()
        }
    }
}

async fn save_hook(state: AppState, record: Result<Option<autobrr::Acquisition>>) -> impl IntoResponse {
    match record {
        Ok(Some(record)) => match task::spawn_blocking(move || -> Result<StatusCode> {
            state.database.store_acquisition(&record)?;
            Ok(StatusCode::OK)
        }).await {
            Ok(Ok(status)) => status,
            _ => StatusCode::INTERNAL_SERVER_ERROR,
        },
        Ok(None) => StatusCode::OK,
        Err(error) => { tracing::warn!(error = ?error, "invalid acquisition webhook"); StatusCode::BAD_REQUEST }
    }
}

async fn autobrr_hook(State(state): State<AppState>, Json(payload): Json<autobrr::AutobrrWebhook>) -> impl IntoResponse {
    save_hook(state, autobrr::from_autobrr(payload).map(Some)).await
}

async fn arr_hook(State(state): State<AppState>, Path(origin): Path<String>, Json(payload): Json<serde_json::Value>) -> impl IntoResponse {
    if !matches!(origin.as_str(), "sonarr" | "radarr") { return StatusCode::NOT_FOUND.into_response(); }
    save_hook(state, autobrr::from_arr(&origin, &payload)).await.into_response()
}

fn settings_json(
    config: &Config,
    database: &Database,
    active_auth: Option<&crate::auth::AuthRuntime>,
) -> Result<serde_json::Value> {
    let oidc = active_auth.and_then(|auth| auth.oidc_settings());
    let mut categories: std::collections::BTreeSet<String> = database.load_analytics()?.torrents.values()
        .map(|t| crate::config::base_category(&t.category).to_owned()).filter(|c| !c.is_empty()).collect();
    categories.extend(config.managed_categories.iter().cloned());
    categories.extend(database.available_categories()?);
    Ok(json!({
        "available_categories": categories,
        "integrations": crate::integrations::settings(config, database)?,
        "authentication": {
            "active": {
                "enabled": active_auth.is_some(),
                "mode": active_auth.map(|auth| auth.mode().as_str()).unwrap_or("none"),
                "local_enabled": active_auth.is_some_and(|auth| auth.local_enabled()),
                "oidc_enabled": active_auth.is_some_and(|auth| auth.oidc_enabled()),
            },
            "oidc": {
                "enabled": oidc.is_some(),
                "issuer_url": oidc.as_ref().map(|value| value.issuer_url.as_str()).unwrap_or(""),
                "client_id": oidc.as_ref().map(|value| value.client_id.as_str()).unwrap_or(""),
                "redirect_url": oidc.as_ref().map(|value| value.redirect_url.as_str()).unwrap_or(""),
                "auto_redirect": oidc.as_ref().is_some_and(|value| value.auto_redirect),
                "allowed_subjects": oidc.as_ref().map(|value| &value.allowed_subjects).cloned().unwrap_or_default(),
                "client_secret_set": active_auth.is_some_and(|auth| auth.oidc_secret_set()),
            },
        },
        "webhook_address": config.webhook_address,
        "apply_locked": config.fixture_path.is_some(),
        "password_locked": config.qbittorrent.password_file.is_some(),
        "password_set": config.qbittorrent.password_file.is_some() || database.qbittorrent_password()?.is_some(),
        "theme": config.theme,
        "palette": config.palette,
        "hide_public_trackers": config.hide_public_trackers,
        "management": {
            "qbittorrent_address": config.qbittorrent.address,
            "username": config.qbittorrent.username,
            "disk_path": config.disk_path,
            "apply": config.apply && config.fixture_path.is_none(),
            "interval_seconds": config.interval_seconds,
            "grace_days": config.grace_days,
            "high_watermark": config.high_watermark,
            "low_watermark": config.low_watermark,
            "managed_categories": config.managed_categories,
        }
    }))
}

async fn settings(State(state): State<AppState>) -> impl IntoResponse {
    let config = state.config.lock().await.clone();
    let database = state.database.clone();
    let active_auth = state.auth.clone();
    match task::spawn_blocking(move || -> Result<_> {
        settings_json(&config, &database, active_auth.as_deref())
    }).await {
        Ok(Ok(value)) => ([(CACHE_CONTROL, "no-store")], Json(value)).into_response(),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct IntegrationSettingsInput {
    address: String,
    #[serde(default)]
    api_key: String,
    filter_ids: Option<Vec<u64>>,
}

#[derive(Deserialize)]
struct SettingsInput {
    #[serde(flatten)]
    preferences: Preferences,
    password: Option<String>,
    webhook_address: Option<String>,
    #[serde(default)]
    integrations: std::collections::BTreeMap<String, IntegrationSettingsInput>,
    #[serde(default)]
    reset: bool,
    #[serde(default)]
    tracker_changes: Vec<TrackerAlias>,
}

async fn set_settings(State(state): State<AppState>, Json(input): Json<SettingsInput>) -> impl IntoResponse {
    let SettingsInput { preferences: patch, password, webhook_address, integrations, reset, tracker_changes } = input;
    let Ok(_permit) = state.runner.clone().try_acquire_owned() else { return (StatusCode::CONFLICT, Json(json!({"error":"A run is in progress"}))).into_response(); };
    let mut current = state.config.lock().await;
    if current.fixture_path.is_some() { return StatusCode::FORBIDDEN.into_response(); }
    let mut config = if reset {
        match current.reload(&state.config_path) {
            Ok(config) => config,
            Err(error) => {
                tracing::warn!(error = ?error, "cannot reload settings");
                return (StatusCode::BAD_REQUEST, Json(json!({"error": format!("Cannot reload configuration: {error:#}")}))).into_response();
            }
        }
    } else {
        let mut config = current.clone();
        patch.apply(&mut config);
        config
    };
    let password = if reset { None } else { password };
    let mut keys = Vec::new();
    if !reset {
        if let Some(address) = webhook_address {
            config.webhook_address = address.trim().to_owned();
        }
        for (name, input) in integrations {
            let Some(service) = crate::integrations::service_mut(&mut config, &name) else {
                return (StatusCode::BAD_REQUEST, Json(json!({"error":"Unknown integration"}))).into_response();
            };
            service.address = input.address.trim().to_owned();
            service.filter_ids = input.filter_ids;
            if !input.api_key.is_empty() {
                if service.api_key_file.is_some() {
                    return (StatusCode::BAD_REQUEST, Json(json!({"error":"API key is managed externally"}))).into_response();
                }
                if input.api_key.trim().is_empty() || input.api_key.contains(['\r', '\n']) {
                    return (StatusCode::BAD_REQUEST, Json(json!({"error":"Invalid API key"}))).into_response();
                }
                keys.push((name, input.api_key.trim().to_owned()));
            }
        }
    }
    if let Err(error) = config.validate() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": error}))).into_response();
    }
    if password.is_some() && config.qbittorrent.password_file.is_some() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "qBittorrent password is managed by a file"}))).into_response();
    }
    if password.as_ref().is_some_and(|value| value.contains(['\r', '\n'])) {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "Password cannot contain line breaks"}))).into_response();
    }
    let mut aliases = BTreeMap::new();
    if !reset {
        for change in tracker_changes {
            if !valid_tracker_change(&config, &change) {
                return (StatusCode::BAD_REQUEST, Json(json!({"error":"Invalid tracker group"}))).into_response();
            }
            for host in change.hosts {
                let name = if change.split { host.clone() } else { change.alias.trim().to_owned() };
                aliases.insert(host, name);
            }
        }
    }
    let mut changed_connections = Vec::new();
    if reset || password.is_some() || config.qbittorrent.address != current.qbittorrent.address
        || config.qbittorrent.username != current.qbittorrent.username {
        changed_connections.push("qbittorrent");
    }
    for name in crate::integrations::SERVICES {
        let old = crate::integrations::service(&current, name).unwrap();
        let new = crate::integrations::service(&config, name).unwrap();
        if reset || new.address != old.address || new.filter_ids != old.filter_ids
            || config.webhook_address != current.webhook_address || keys.iter().any(|(key, _)| key == name) {
            changed_connections.push(name);
        }
    }
    let database = state.database.clone();
    let saved = config.clone();
    let active_auth = state.auth.clone();
    match task::spawn_blocking(move || -> Result<_> {
        database.save_settings(password.as_deref(), &keys, &aliases)?;
        settings_json(&saved, &database, active_auth.as_deref())
    }).await {
        Ok(Ok(value)) => {
            *current = config.clone();
            state.startup_connections.send_modify(|results| {
                for name in changed_connections { results.insert(name.to_owned(), json!({"state":"idle"})); }
            });
            state.status.lock().await.can_run = config.apply || config.fixture_path.is_some();
            state.schedule.send_if_modified(|seconds| {
                if *seconds == config.interval_seconds { false } else { *seconds = config.interval_seconds; true }
            });
            ([(CACHE_CONTROL, "no-store")], Json(value)).into_response()
        },
        Ok(Err(error)) => {
            tracing::error!(error = ?error, "cannot save settings");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        },
        Err(error) => {
            tracing::error!(error = %error, "settings task failed");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn integration(State(state): State<AppState>, Path(name): Path<String>, Json(input): Json<crate::integrations::Request>) -> impl IntoResponse {
    use crate::integrations::{self, Operation};
    if !integrations::SERVICES.contains(&name.as_str()) { return StatusCode::NOT_FOUND.into_response(); }
    let operation = input.operation;
    let _permit = if operation == Operation::Inspect { None } else {
        let Ok(permit) = state.runner.clone().try_acquire_owned() else { return (StatusCode::CONFLICT, Json(json!({"error":"A run is in progress"}))).into_response(); };
        Some(permit)
    };
    let mut cfg = state.config.lock().await.clone();
    let saved_service = integrations::service(&cfg, &name).unwrap().clone();
    let saved_callback = cfg.webhook_address.clone();
    let supplied = if operation == Operation::Inspect {
        let service = integrations::service_mut(&mut cfg, &name).unwrap();
        if let Some(address) = input.address {
            service.address = address.trim().to_owned();
        }
        if name == "autobrr" {
            service.filter_ids = input.filter_ids;
        }
        if input.api_key.as_ref().is_some_and(|key| key.trim().is_empty() || key.contains(['\r', '\n'])) {
            return (StatusCode::BAD_REQUEST, Json(json!({"error":"Invalid API key"}))).into_response();
        }
        if service.api_key_file.is_some() && input.api_key.is_some() {
            return (StatusCode::BAD_REQUEST, Json(json!({"error":"API key is managed externally"}))).into_response();
        }
        if let Some(address) = input.webhook_address {
            cfg.webhook_address = address.trim().to_owned();
        }
        input.api_key
    } else {
        None
    };
    if let Err(error) = cfg.validate() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error":error}))).into_response();
    }
    let service = integrations::service(&cfg, &name).unwrap();
    let saved = supplied.is_none() && service.address == saved_service.address
        && service.filter_ids == saved_service.filter_ids && cfg.webhook_address == saved_callback;
    let db = state.database.clone();
    let service_name = name.clone();
    let result = task::spawn_blocking(move || {
        integrations::execute(&cfg, &db, &service_name, supplied.as_deref(), operation)
    }).await;
    if saved {
        let value = match &result {
            Ok(Ok(report)) => json!({"state":"ok", "report":report}),
            Ok(Err(error)) => json!({"state":"error", "error":format!("{error:#}")}),
            Err(_) => json!({"state":"error", "error":"Connection check failed"}),
        };
        state.startup_connections.send_modify(|results| { results.insert(name, value); });
    }
    match result {
        Ok(Ok(report)) => ([(CACHE_CONTROL,"no-store")],Json(report)).into_response(),
        Ok(Err(error)) => (StatusCode::BAD_REQUEST, Json(json!({"error":format!("{error:#}")}))).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

fn check_qbittorrent(cfg: &Config, db: &Database, supplied: Option<String>) -> Result<()> {
    let password = match supplied {
        Some(password) if cfg.qbittorrent.password_file.is_none() => password,
        _ => crate::load_password(cfg, db)?,
    };
    let conn = crate::qbittorrent::ConnectionInfo::new(&cfg.qbittorrent.address, None, std::path::Path::new(&cfg.disk_path))?;
    crate::qbittorrent::login(&conn, &cfg.qbittorrent.username, &password)?;
    crate::qbittorrent::get_categories(&conn)?;
    Ok(())
}

fn check_startup_connection(cfg: &Config, db: &Database, name: &str) -> Result<Option<serde_json::Value>> {
    if cfg.fixture_path.is_some() { return Ok(None); }
    if name == "qbittorrent" {
        if cfg.qbittorrent.password_file.is_none() && db.qbittorrent_password()?.is_none() {
            return Ok(None);
        }
        check_qbittorrent(cfg, db, None)?;
        return Ok(Some(json!({"connected":true})));
    }
    let service = crate::integrations::service(cfg, name).context("Unknown integration")?;
    if service.address.is_empty() || (service.api_key_file.is_none() && db.integration_key(name)?.is_none()) {
        return Ok(None);
    }
    crate::integrations::execute(cfg, db, name, None, crate::integrations::Operation::Inspect).map(Some)
}

async fn startup_connection(State(state): State<AppState>, Path(name): Path<String>) -> impl IntoResponse {
    if name != "qbittorrent" && !crate::integrations::SERVICES.contains(&name.as_str()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut status = state.startup_connections.subscribe();
    let value = match status.wait_for(|results| results.contains_key(&name)).await {
        Ok(results) => results.get(&name).cloned().unwrap_or_else(|| json!({"state":"idle"})),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    ([(CACHE_CONTROL, "no-store")], Json(value)).into_response()
}

#[derive(Deserialize)]
struct QbitTest { address: String, username: String, password: Option<String> }
async fn test_qbittorrent(State(state): State<AppState>, Json(input): Json<QbitTest>) -> impl IntoResponse {
    let mut cfg = state.config.lock().await.clone();
    let saved = cfg.qbittorrent.address == input.address && cfg.qbittorrent.username == input.username && input.password.is_none();
    cfg.qbittorrent.address = input.address;
    cfg.qbittorrent.username = input.username;
    if let Err(error) = cfg.validate() { return (StatusCode::BAD_REQUEST,Json(json!({"error":error}))).into_response(); }
    let db = state.database.clone();
    let result = task::spawn_blocking(move || check_qbittorrent(&cfg, &db, input.password)).await;
    if saved {
        let value = match &result {
            Ok(Ok(())) => json!({"state":"ok", "report":{"connected":true}}),
            Ok(Err(error)) => json!({"state":"error", "error":format!("{error:#}")}),
            Err(_) => json!({"state":"error", "error":"Connection check failed"}),
        };
        state.startup_connections.send_modify(|results| { results.insert("qbittorrent".into(), value); });
    }
    match result { Ok(Ok(())) => Json(json!({"connected":true})).into_response(), Ok(Err(error)) => (StatusCode::BAD_REQUEST,Json(json!({"error":format!("{error:#}")}))).into_response(), Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response() }
}

async fn trackers(State(state): State<AppState>) -> impl IntoResponse {
    let config = state.config.lock().await.clone();
    match task::spawn_blocking(move || -> Result<_> {
        use std::collections::{BTreeMap, BTreeSet};
        let cfg = state.database.display_config(&config)?;
        let analytics = state.database.load_analytics()?;
        let public_hosts =
            crate::analytics::public_only_hosts(&analytics, &state.database.load_activity()?);
        let display = crate::dashboard::TrackerDisplay::new(&cfg, &analytics, &public_hosts);
        let mut primary_hosts: BTreeSet<_> = BTreeSet::new();
        let mut groups: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();

        for torrent in analytics.torrents.values() {
            let primary = crate::config::tracker_host(&torrent.tracker);
            if display.torrent_label(torrent) != "Public" {
                primary_hosts.insert(primary);
            }

            let hosts: BTreeSet<_> = torrent
                .tracker_domains
                .iter()
                .chain(std::iter::once(&torrent.tracker))
                .map(|raw| crate::config::tracker_host(raw))
                .filter(|host| !matches!(host.as_str(), "public" | "unknown"))
                .collect();
            for host in hosts {
                let label = display.label(&host);
                groups.entry(label).or_default().insert(host);
            }
        }

        groups
            .entry("Public".into())
            .or_default()
            .extend(
                public_hosts
                    .iter()
                    .map(|host| crate::config::tracker_host(host))
                    .filter(|host| !matches!(host.as_str(), "public" | "unknown"))
            );

        let rows: Vec<_> = primary_hosts
            .into_iter()
            .filter(|host| {
                host != "public" && host != "unknown" && !public_hosts.contains(host)
            })
            .map(|host| {
                let alias = display.label(&host);
                groups
                    .entry(alias.clone())
                    .or_default()
                    .insert(host.clone());
                let configured = cfg.tracker_aliases.contains_key(&host)
                    || cfg
                        .tracker_aliases
                        .contains_key(&crate::config::tracker_domain(&host))
                    || crate::config::tracker_group(&cfg, &host).is_some()
                    || crate::config::tracker_group(
                        &cfg,
                        &crate::config::tracker_domain(&host),
                    )
                    .is_some();
                json!({"host":host,"alias":alias,"configured":configured})
            })
            .collect();

        Ok(json!({"rows":rows,"groups":groups}))
    })
    .await
    {
        Ok(Ok(payload)) => Json(payload).into_response(),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct TrackerAlias { hosts: Vec<String>, alias: String, #[serde(default)] split: bool }

fn valid_tracker_change(config: &Config, input: &TrackerAlias) -> bool {
    let alias = input.alias.trim().to_owned();
    let invalid = input.hosts.is_empty() || input.hosts.len() > 1000 || alias.len() > 80 || alias.eq_ignore_ascii_case("public") || input.hosts.iter().any(|host| {
        crate::config::tracker_host(host) != *host || host == "public" || host == "unknown" || host.chars().any(char::is_whitespace)
        || config.tracker_aliases.contains_key(host) || config.tracker_aliases.contains_key(&crate::config::tracker_domain(host))
        || crate::config::tracker_group(config, host).is_some() || crate::config::tracker_group(config, &crate::config::tracker_domain(host)).is_some()
    });
    !invalid
}

async fn set_tracker_alias(State(state): State<AppState>, Json(input): Json<TrackerAlias>) -> impl IntoResponse {
    let config = state.config.lock().await.clone();
    if !valid_tracker_change(&config, &input) { return StatusCode::BAD_REQUEST; }
    let alias = input.alias.trim().to_owned();
    if config.fixture_path.is_some() { return StatusCode::FORBIDDEN; }
    match task::spawn_blocking(move || state.database.set_tracker_aliases(&input.hosts, &alias, input.split)).await {
        Ok(Ok(())) => StatusCode::NO_CONTENT,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

async fn autobrr_data(State(state): State<AppState>, Query(filter): Query<autobrr::ReportFilter>) -> impl IntoResponse {
    let config = state.config.lock().await.clone();
    let database = state.database.clone();
    match task::spawn_blocking(move || autobrr::report(&database.display_config(&config)?, &database, filter)).await {
        Ok(Ok(payload)) => {
            ([(CACHE_CONTROL, "no-store")], Json(payload)).into_response()
        }
        Ok(Err(error)) => {
            tracing::error!(error = %error, "cannot load Autobrr analytics");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"cannot load Autobrr analytics"}))).into_response()
        }
        Err(error) => {
            tracing::error!(error = %error, "Autobrr analytics task failed");
            (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error":"Autobrr analytics task failed"}))).into_response()
        }
    }
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut terminate = tokio::signal::unix::signal(
            tokio::signal::unix::SignalKind::terminate(),
        ).expect("failed to install SIGTERM handler");
        tokio::select! {
            result = tokio::signal::ctrl_c() => {
                if let Err(error) = result {
                    tracing::error!(error = %error, "failed to listen for SIGINT");
                }
            }
            _ = terminate.recv() => {}
        }
    }
    #[cfg(not(unix))]
    if let Err(error) = tokio::signal::ctrl_c().await {
        tracing::error!(error = %error, "failed to listen for shutdown signal");
    }
    tracing::info!("shutdown signal received");
}


#[cfg(test)]
mod deleted_leaderboard_tests {
    use super::*;

    #[test]
    fn deleted_flags_survive_dashboard_period_rebuilds() {
        let saved = json!({
            "all": {
                "torrents": [
                    {"hash": "deleted", "is_deleted": true},
                    {"hash": "present", "is_deleted": false}
                ]
            },
            "week": {
                "torrents": [
                    {"hash": "deleted", "is_deleted": true}
                ]
            }
        });
        let mut rebuilt = json!({
            "all": {
                "torrents": [
                    {"hash": "deleted", "is_deleted": false},
                    {"hash": "present", "is_deleted": false},
                    {"hash": "new", "is_deleted": false}
                ]
            },
            "week": {
                "torrents": [
                    {"hash": "deleted", "is_deleted": false}
                ]
            },
            "month": {
                "torrents": [
                    {"hash": "deleted", "is_deleted": false}
                ]
            }
        });

        preserve_deleted_flags(&mut rebuilt, &saved);

        assert_eq!(rebuilt["all"]["torrents"][0]["is_deleted"], true);
        assert_eq!(rebuilt["all"]["torrents"][1]["is_deleted"], false);
        assert_eq!(rebuilt["all"]["torrents"][2]["is_deleted"], false);
        assert_eq!(rebuilt["week"]["torrents"][0]["is_deleted"], true);
        // A period without a saved marker must not inherit another period's status.
        assert_eq!(rebuilt["month"]["torrents"][0]["is_deleted"], false);
    }

    #[test]
    fn missing_legacy_deletion_flags_are_left_unchanged() {
        let saved = json!({
            "all": {
                "torrents": [
                    {"hash": "legacy"}
                ]
            }
        });
        let mut rebuilt = json!({
            "all": {
                "torrents": [
                    {"hash": "legacy", "is_deleted": false}
                ]
            }
        });

        preserve_deleted_flags(&mut rebuilt, &saved);

        assert_eq!(rebuilt["all"]["torrents"][0]["is_deleted"], false);
    }
}

#[cfg(test)]
mod settings_tests {
    use super::*;

    #[test]
    fn settings_can_save_multiple_integrations_with_management() {
        let input: SettingsInput = serde_json::from_value(json!({
            "grace_days": 14,
            "webhook_address": "http://graine:3000",
            "password": "qbit-secret",
            "integrations": {
                "autobrr": {"address":"http://autobrr:7474", "api_key":"new-key", "filter_ids":[1, 3]},
                "sonarr": {"address":"http://sonarr:8989", "filter_ids":null}
            }
        })).unwrap();
        assert_eq!(input.preferences.grace_days, Some(14));
        assert_eq!(input.webhook_address.as_deref(), Some("http://graine:3000"));
        assert_eq!(input.password.as_deref(), Some("qbit-secret"));
        assert_eq!(input.integrations["autobrr"].filter_ids.as_deref(), Some(&[1, 3][..]));
        assert_eq!(input.integrations["autobrr"].api_key, "new-key");
        assert!(input.integrations["sonarr"].api_key.is_empty());
        assert!(!input.integrations.contains_key("radarr"));
        let theme_only: SettingsInput = serde_json::from_value(json!({"theme":"dark"})).unwrap();
        assert!(theme_only.integrations.is_empty());
        assert!(theme_only.password.is_none());
    }
}
