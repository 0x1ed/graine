use crate::{autobrr, config::{Config, Preferences}, db::{Database, RunFilter}, engine::run_management_cycle, util::now_unix};
use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::Body,
    extract::{Path, Query, State},
    http::{Response, StatusCode, header::{CACHE_CONTROL, CONTENT_TYPE}},
    response::IntoResponse,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{path::PathBuf, sync::Arc, time::{Duration, Instant}};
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
    force_dry: bool,
    schedule: watch::Sender<u64>,
    // A single permit protects qBittorrent / SQLite against overlapping manual and timed runs.
    runner: Arc<Semaphore>,
    status: Arc<Mutex<RunStatus>>,
}

pub(crate) async fn run(config: Config, config_path: PathBuf, database: Database, force_dry: bool) -> Result<()> {
    let can_run = config.management_enabled || config.fixture_path.is_some();
    let interval_seconds = config.interval_seconds;
    let (schedule, mut schedule_changes) = watch::channel(interval_seconds);
    let state = AppState {
        config: Arc::new(Mutex::new(config.clone())),
        config_path,
        database,
        force_dry,
        schedule,
        runner: Arc::new(Semaphore::new(1)),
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

    let api = Router::new()
        .route("/api/health", get(health))
        .route("/api/dashboard", get(dashboard))
        .route("/api/run/status", get(run_status))
        .route("/api/run", post(manual_run))
        .route("/api/runs", get(run_history))
        .route("/api/autobrr", get(autobrr_data))
        .route("/api/webhooks/autobrr", post(autobrr_hook))
        .route("/api/webhooks/{origin}", post(arr_hook))
        .route("/api/trackers", get(trackers).post(set_tracker_alias))
        .route("/api/settings", get(settings).post(set_settings))
        .with_state(state.clone());

    let index_file = config.web_dir.join("index.html");
    let static_files = ServeDir::new(&config.web_dir)
        .not_found_service(tower_http::services::ServeFile::new(index_file));
    let app = api
        .fallback_service(static_files)
        .layer(TraceLayer::new_for_http());

    if config.management_enabled {
        let worker = state.clone();
        task::spawn(async move {
            start_cycle(&worker, "scheduled").await;
            loop {
                let seconds = *schedule_changes.borrow_and_update();
                tokio::select! {
                    _ = sleep(Duration::from_secs(seconds)) => {
                        if !start_cycle(&worker, "scheduled").await {
                            tracing::info!("scheduled management cycle skipped: already running");
                        }
                    }
                    changed = schedule_changes.changed() => {
                        if changed.is_err() { break; }
                    }
                }
            }
        });
    } else {
        tracing::info!("periodic management worker disabled; serving stored dashboard only");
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
        let mut status = state.status.lock().await;
        status.running = true;
        status.started_at = Some(now_unix());
        status.last_error = None;
    }

    let state = state.clone();
    task::spawn(async move {
        let config = state.config.lock().await.clone();
        let database = state.database.clone();
        let force_dry = state.force_dry;
        let result = task::spawn_blocking(move || {
            let mode = if config.fixture_path.is_some() { "fixture" }
                else if config.dry_run || force_dry { "dry" } else { "live" };
            let started = Instant::now();
            let record_id = database.begin_management_run(trigger, mode, now_unix())?;
            let outcome = (|| {
                let password = if config.fixture_path.is_some() {
                    None
                } else {
                    Some(crate::load_password(&config, &database)?)
                };
                run_management_cycle(&config, &database, password.as_deref(), force_dry)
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
}

async fn run_history(
    State(state): State<AppState>, Query(query): Query<RunsQuery>,
) -> impl IntoResponse {
    let limit = query.limit.unwrap_or(30).clamp(1, 100);
    let config = state.config.lock().await.clone();
    match task::spawn_blocking(move || {
        let mut runs = state.database.list_management_runs(query.before, limit, query.filter.unwrap_or(RunFilter::Activity))?;
        let cfg = state.database.display_config(&config)?;
        let analytics = state.database.load_analytics()?;
        let public_hosts = crate::analytics::public_only_hosts(&analytics, &state.database.load_activity()?);
        let display = crate::dashboard::TrackerDisplay { config: &cfg, analytics: &analytics, public_hosts: &public_hosts };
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

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok" }))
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
        let display = crate::dashboard::TrackerDisplay { config: &cfg, analytics: &analytics, public_hosts: &public_hosts };
        let preview = matches!(payload.pointer("/run/mode").and_then(|v| v.as_str()), Some("dry" | "fixture"));
        if !preview && !analytics.torrents.is_empty() {
            let timestamp = payload["generated_at"].as_u64().unwrap_or_else(now_unix);
            let now = analytics.torrents.values().map(|t| t.last_seen_at).max().unwrap_or(timestamp).max(timestamp);
            payload["periods"] = serde_json::to_value(crate::analytics::build_periods(&analytics, &events, &[], &input.acquisitions, now, &|host| crate::config::tracker_label(&cfg, host)))?;
        } else {
            display.periods(&mut payload);
        }
        display.ranking(&mut payload);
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
    let config = state.config.lock().await.clone();
    if state.force_dry || config.fixture_path.is_some() {
        return StatusCode::FORBIDDEN;
    }
    if config.dry_run { return StatusCode::FORBIDDEN; }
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

fn settings_json(config: &Config, database: &Database, force_dry: bool) -> Result<serde_json::Value> {
    let mut categories: std::collections::BTreeSet<String> = database.load_analytics()?.torrents.values()
        .map(|t| crate::config::base_category(&t.category).to_owned()).filter(|c| !c.is_empty()).collect();
    categories.extend(config.managed_categories.iter().cloned());
    categories.extend(database.available_categories()?);
    Ok(json!({
        "available_categories": categories,
        "preview_locked": force_dry || config.fixture_path.is_some(),
        "password_locked": config.password_file.is_some(),
        "password_set": config.password_file.is_some() || database.qbittorrent_password()?.is_some(),
        "theme": config.theme,
        "hide_public_trackers": config.hide_public_trackers,
        "management": {
            "qbittorrent_address": config.qbittorrent_address,
            "username": config.username,
            "disk_path": config.disk_path,
            "dry_run": config.dry_run || force_dry || config.fixture_path.is_some(),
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
    match task::spawn_blocking(move || -> Result<_> {
        settings_json(&config, &state.database, state.force_dry)
    }).await {
        Ok(Ok(value)) => ([(CACHE_CONTROL, "no-store")], Json(value)).into_response(),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct SettingsInput {
    #[serde(flatten)]
    preferences: Preferences,
    password: Option<String>,
    #[serde(default)]
    reset: bool,
}

async fn set_settings(State(state): State<AppState>, Json(input): Json<SettingsInput>) -> impl IntoResponse {
    let SettingsInput { preferences: patch, password, reset } = input;
    let mut current = state.config.lock().await;
    if current.fixture_path.is_some() { return StatusCode::FORBIDDEN.into_response(); }
    let config = if reset {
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
    if let Err(error) = config.validate() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": error}))).into_response();
    }
    if password.is_some() && config.password_file.is_some() {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "qBittorrent password is managed by a file"}))).into_response();
    }
    if password.as_ref().is_some_and(|value| value.contains(['\r', '\n'])) {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "Password cannot contain line breaks"}))).into_response();
    }
    let database = state.database.clone();
    let force_dry = state.force_dry;
    let saved = config.clone();
    match task::spawn_blocking(move || -> Result<_> {
        if let Some(password) = password.as_deref() {
            database.set_qbittorrent_password(password)?;
        }
        settings_json(&saved, &database, force_dry)
    }).await {
        Ok(Ok(value)) => {
            *current = config.clone();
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

async fn trackers(State(state): State<AppState>) -> impl IntoResponse {
    let config = state.config.lock().await.clone();
    match task::spawn_blocking(move || -> Result<_> {
        use std::collections::{BTreeMap, BTreeSet};
        use crate::config::{tracker_domain, tracker_label};
        let cfg = state.database.display_config(&config)?;
        let analytics = state.database.load_analytics()?;
        let public_hosts = crate::analytics::public_only_hosts(&analytics, &state.database.load_activity()?);
        let mut primary_hosts: BTreeSet<_> = BTreeSet::new();
        let mut groups: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for torrent in analytics.torrents.values() {
            let label = if torrent.is_private == Some(false) { "Public".to_owned() } else {
                primary_hosts.insert(torrent.tracker.clone());
                tracker_label(&cfg, &torrent.tracker)
            };
            let hosts = groups.entry(label).or_default();
            hosts.extend(torrent.tracker_domains.iter().cloned());
            if torrent.tracker != "public" && torrent.tracker != "unknown" { hosts.insert(torrent.tracker.clone()); }
        }
        groups.entry("Public".into()).or_default().extend(public_hosts.iter().filter(|h| h.as_str() != "public" && h.as_str() != "unknown").cloned());
        let rows: Vec<_> = primary_hosts.into_iter().filter(|host| {
            host != "public" && host != "unknown" && !public_hosts.contains(host)
        }).map(|host| {
            let alias = tracker_label(&cfg, &host);
            groups.entry(alias.clone()).or_default().insert(host.clone());
            let configured = config.tracker_aliases.contains_key(&host) || config.tracker_aliases.contains_key(&tracker_domain(&host)) || crate::config::tracker_group(&config, &host).is_some() || crate::config::tracker_group(&config, &tracker_domain(&host)).is_some();
            json!({"host":host,"alias":alias,"configured":configured})
        }).collect();
        Ok(json!({"rows":rows,"groups":groups}))
    }).await {
        Ok(Ok(payload)) => Json(payload).into_response(),
        _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct TrackerAlias { hosts: Vec<String>, alias: String, #[serde(default)] split: bool }

async fn set_tracker_alias(State(state): State<AppState>, Json(input): Json<TrackerAlias>) -> impl IntoResponse {
    let config = state.config.lock().await.clone();
    let alias = input.alias.trim().to_owned();
    if input.hosts.is_empty() || input.hosts.len() > 1000 || alias.len() > 80 || alias.eq_ignore_ascii_case("public") || input.hosts.iter().any(|host| {
        crate::config::tracker_host(host) != *host || host == "public" || host == "unknown" || host.chars().any(char::is_whitespace)
        || config.tracker_aliases.contains_key(host) || config.tracker_aliases.contains_key(&crate::config::tracker_domain(host))
        || crate::config::tracker_group(&config, host).is_some() || crate::config::tracker_group(&config, &crate::config::tracker_domain(host)).is_some()
    }) { return StatusCode::BAD_REQUEST; }
    if config.fixture_path.is_some() { return StatusCode::FORBIDDEN; }
    match task::spawn_blocking(move || state.database.set_tracker_aliases(&input.hosts, &alias, input.split)).await {
        Ok(Ok(())) => StatusCode::NO_CONTENT,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

async fn autobrr_data(State(state): State<AppState>) -> impl IntoResponse {
    let config = state.config.lock().await.clone();
    let database = state.database.clone();
    match task::spawn_blocking(move || autobrr::report(&database.display_config(&config)?, &database)).await {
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

