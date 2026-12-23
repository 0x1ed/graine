use anyhow::{Context, Result, bail, ensure};
use axum::http::HeaderMap;
use base64::{Engine as _, engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD}};
use ring::{
    digest::{SHA256, digest},
    hmac,
    pbkdf2,
    rand::{SecureRandom, SystemRandom},
    signature::{
        ECDSA_P256_SHA256_FIXED, ED25519, RSA_PKCS1_2048_8192_SHA256,
        RsaPublicKeyComponents, UnparsedPublicKey,
    },
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{num::NonZeroU32, time::Duration};

const SESSION_COOKIE: &str = "graine_session";
const OIDC_STATE_COOKIE: &str = "graine_oidc_state";
const SESSION_TTL: u64 = 12 * 60 * 60;
const OIDC_FLOW_TTL: u64 = 10 * 60;
const PBKDF2_ITERATIONS: u32 = 310_000;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum AuthMode {
    Local,
    Oidc,
    None,
}

impl AuthMode {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Oidc => "oidc",
            Self::None => "none",
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct AuthConfig {
    pub(crate) enabled: Option<bool>,
    pub(crate) mode: Option<AuthMode>,
    pub(crate) session_secret_file: Option<std::path::PathBuf>,
    pub(crate) cookie_secure: bool,
    pub(crate) local: Option<LocalAuthConfig>,
    pub(crate) oidc: Option<OidcConfig>,
}

impl Default for AuthConfig {
    fn default() -> Self {
        Self {
            enabled: None,
            mode: None,
            session_secret_file: None,
            cookie_secure: true,
            local: None,
            oidc: None,
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LocalAuthConfig {
    pub(crate) username: String,
    pub(crate) password_file: std::path::PathBuf,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct OidcConfig {
    pub(crate) issuer_url: String,
    pub(crate) client_id: String,
    #[serde(default)]
    pub(crate) client_secret_file: Option<std::path::PathBuf>,
    pub(crate) redirect_url: String,
    #[serde(default)]
    pub(crate) auto_redirect: bool,
    #[serde(default)]
    pub(crate) allowed_subjects: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct OidcSettings {
    pub(crate) issuer_url: String,
    pub(crate) client_id: String,
    pub(crate) redirect_url: String,
    #[serde(default)]
    pub(crate) auto_redirect: bool,
    #[serde(default)]
    pub(crate) allowed_subjects: Vec<String>,
}

impl OidcSettings {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if self.client_id.trim().is_empty() {
            return Err("OIDC client ID cannot be empty".into());
        }
        if !is_http_url(&self.issuer_url) || !is_http_url(&self.redirect_url) {
            return Err("OIDC issuer and redirect URL must be absolute HTTP(S) URLs".into());
        }
        if self.allowed_subjects.iter().any(|subject| subject.trim().is_empty()) {
            return Err("Allowed subjects cannot contain empty values".into());
        }
        Ok(())
    }
}

impl AuthConfig {
    pub(crate) fn enabled(&self) -> bool {
        self.enabled.unwrap_or(true)
    }

    pub(crate) fn validate(&self) -> Result<(), String> {
        if !self.enabled() {
            return Ok(());
        }
        if self.mode == Some(AuthMode::Oidc) && self.oidc.is_none() {
            return Err("auth.mode = \"oidc\" requires [auth.oidc]".into());
        }
        if self.session_secret_file.as_ref().is_some_and(|path| path.as_os_str().is_empty()) {
            return Err("auth.session_secret_file cannot be empty".into());
        }
        if let Some(local) = &self.local {
            if local.username.trim().is_empty() {
                return Err("auth.local.username cannot be empty".into());
            }
            if local.password_file.as_os_str().is_empty() {
                return Err("auth.local.password_file cannot be empty".into());
            }
        }
        if let Some(oidc) = &self.oidc {
            if oidc.client_id.trim().is_empty() {
                return Err("auth.oidc.client_id cannot be empty".into());
            }
            if oidc.client_secret_file.as_ref().is_some_and(|path| path.as_os_str().is_empty()) {
                return Err("auth.oidc.client_secret_file cannot be empty".into());
            }
            OidcSettings {
                issuer_url: oidc.issuer_url.clone(),
                client_id: oidc.client_id.clone(),
                redirect_url: oidc.redirect_url.clone(),
                auto_redirect: oidc.auto_redirect,
                allowed_subjects: oidc.allowed_subjects.clone(),
            }.validate()?;
        }
        Ok(())
    }
}

#[derive(Clone)]
struct LocalCredentials {
    username: String,
    salt: Vec<u8>,
    hash: Vec<u8>,
}

impl LocalCredentials {
    fn new(username: &str, password: &str) -> Result<Self> {
        ensure!(!username.trim().is_empty(), "local authentication username cannot be empty");
        ensure!(!password.is_empty(), "local authentication password cannot be empty");
        let mut salt = vec![0u8; 16];
        SystemRandom::new().fill(&mut salt)
            .map_err(|_| anyhow::anyhow!("cannot generate password salt"))?;
        let mut hash = vec![0u8; 32];
        pbkdf2::derive(
            pbkdf2::PBKDF2_HMAC_SHA256,
            NonZeroU32::new(PBKDF2_ITERATIONS).expect("nonzero PBKDF2 iterations"),
            &salt,
            password.as_bytes(),
            &mut hash,
        );
        Ok(Self { username: username.to_owned(), salt, hash })
    }

    fn from_stored(username: String, salt: Vec<u8>, hash: Vec<u8>) -> Self {
        Self { username, salt, hash }
    }
}

#[derive(Clone)]
struct OidcRuntime {
    issuer_url: String,
    client_id: String,
    client_secret: String,
    redirect_url: String,
    auto_redirect: bool,
    allowed_subjects: Vec<String>,
}

pub(crate) struct AuthRuntime {
    local: std::sync::RwLock<Option<LocalCredentials>>,
    oidc: std::sync::RwLock<Option<OidcRuntime>>,
    mode: std::sync::RwLock<AuthMode>,
    session_generation: std::sync::RwLock<u64>,
    signing_secret: Vec<u8>,
    cookie_secure: bool,
}

pub(crate) struct OidcFlow {
    state: String,
    nonce: String,
    verifier: String,
    created_at: u64,
}

impl OidcFlow {
    pub(crate) fn state(&self) -> &str { &self.state }
    pub(crate) fn created_at(&self) -> u64 { self.created_at }
}

#[derive(Serialize, Deserialize)]
struct SessionClaims {
    username: String,
    subject: String,
    expires_at: u64,
    token_id: String,
    #[serde(default = "local_auth_method")]
    auth_method: String,
    #[serde(default)]
    generation: u64,
}

fn local_auth_method() -> String { "local".into() }

struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
}

pub(crate) type AuthRuntimeLoad = (Option<AuthRuntime>, Option<(String, String)>);

impl AuthRuntime {
    pub(crate) fn load(
        config: &AuthConfig,
        database: &crate::db::Database,
    ) -> Result<AuthRuntimeLoad> {
        if !config.enabled() {
            return Ok((None, None));
        }

        let signing_secret = if let Some(secret_path) = &config.session_secret_file {
            let mut secret = std::fs::read(secret_path)
                .with_context(|| format!("cannot read authentication session secret {}", secret_path.display()))?;
            while matches!(secret.last(), Some(b'\r' | b'\n')) {
                secret.pop();
            }
            ensure!(secret.len() >= 32, "authentication session secret must contain at least 32 bytes");
            secret
        } else {
            let mut generated = vec![0u8; 32];
            SystemRandom::new().fill(&mut generated)
                .map_err(|_| anyhow::anyhow!("cannot generate authentication session secret"))?;
            database.get_or_create_auth_session_secret(&generated)?
        };

        let oidc = if let Some(oidc) = &config.oidc {
            let secret_path = oidc.client_secret_file.as_ref()
                .context("auth.oidc.client_secret_file is required when OIDC is configured in config.toml")?;
            let client_secret = std::fs::read_to_string(secret_path)
                .with_context(|| format!("cannot read OIDC client secret file {}", secret_path.display()))?;
            let client_secret = client_secret.trim().to_owned();
            ensure!(!client_secret.is_empty(), "OIDC client secret file is empty");
            Some(OidcRuntime {
                issuer_url: oidc.issuer_url.clone(),
                client_id: oidc.client_id.clone(),
                client_secret,
                redirect_url: oidc.redirect_url.clone(),
                auto_redirect: oidc.auto_redirect,
                allowed_subjects: oidc.allowed_subjects.clone(),
            })
        } else {
            match database.auth_oidc_override()? {
                Some(Some(settings)) => {
                    settings.validate().map_err(anyhow::Error::msg)?;
                    let client_secret = database.auth_oidc_client_secret()?
                        .context("OIDC settings are saved but the client secret is missing")?;
                    ensure!(!client_secret.trim().is_empty(), "saved OIDC client secret is empty");
                    Some(OidcRuntime {
                        issuer_url: settings.issuer_url,
                        client_id: settings.client_id,
                        client_secret,
                        redirect_url: settings.redirect_url,
                        auto_redirect: settings.auto_redirect,
                        allowed_subjects: settings.allowed_subjects,
                    })
                }
                Some(None) | None => None,
            }
        };

        let saved_mode = database.auth_mode()?.unwrap_or(AuthMode::Local);
        let configured_mode = config.mode.unwrap_or(saved_mode);
        let mode = if configured_mode == AuthMode::Oidc && oidc.is_none() {
            AuthMode::Local
        } else {
            configured_mode
        };
        let mode_changed = mode != saved_mode;
        let mut session_generation = database.auth_session_generation()?;
        if mode_changed {
            session_generation = database.save_auth_mode(mode)?;
        }

        let stored_credentials = database.auth_credentials()?;
        let (local, initial_credentials) = if let Some(local_config) = &config.local {
            let password = std::fs::read_to_string(&local_config.password_file)
                .with_context(|| format!("cannot read local authentication password file {}", local_config.password_file.display()))?;
            let password = password.trim_end_matches(['\r', '\n']).to_owned();
            ensure!(!password.is_empty(), "local authentication password file is empty");

            let credentials = match stored_credentials {
                Some((username, salt, hash))
                    if username == local_config.username
                        && pbkdf2::verify(
                            pbkdf2::PBKDF2_HMAC_SHA256,
                            NonZeroU32::new(PBKDF2_ITERATIONS).expect("nonzero PBKDF2 iterations"),
                            &salt,
                            password.as_bytes(),
                            &hash,
                        ).is_ok() =>
                {
                    LocalCredentials::from_stored(username, salt, hash)
                }
                _ => {
                    let credentials = LocalCredentials::new(&local_config.username, &password)?;
                    database.save_auth_credentials(&credentials.username, &credentials.salt, &credentials.hash)?;
                    if !mode_changed {
                        session_generation = database.save_auth_mode(mode)?;
                    }
                    credentials
                }
            };
            (credentials, None)
        } else if let Some((username, salt, hash)) = stored_credentials {
            (LocalCredentials::from_stored(username, salt, hash), None)
        } else {
            let username = "admin".to_owned();
            let password = random_token()?;
            let credentials = LocalCredentials::new(&username, &password)?;
            database.save_auth_credentials(&credentials.username, &credentials.salt, &credentials.hash)?;
            (credentials, Some((username, password)))
        };



        Ok((Some(Self {
            local: std::sync::RwLock::new(Some(local)),
            oidc: std::sync::RwLock::new(oidc),
            mode: std::sync::RwLock::new(mode),
            session_generation: std::sync::RwLock::new(session_generation),
            signing_secret,
            cookie_secure: config.cookie_secure,
        }), initial_credentials))
    }

    pub(crate) fn mode(&self) -> AuthMode {
        self.mode.read().map(|mode| *mode).unwrap_or(AuthMode::Local)
    }

    pub(crate) fn set_mode(&self, database: &crate::db::Database, mode: AuthMode) -> Result<()> {
        if mode == AuthMode::Oidc && !self.oidc_configured() {
            bail!("OIDC must be configured before it can be selected");
        }
        let generation = database.save_auth_mode(mode)?;
        *self.mode.write().map_err(|_| anyhow::anyhow!("authentication mode lock is unavailable"))? = mode;
        *self.session_generation.write().map_err(|_| anyhow::anyhow!("authentication session lock is unavailable"))? = generation;
        Ok(())
    }

    pub(crate) fn local_enabled(&self) -> bool {
        self.mode() == AuthMode::Local && self.local.read().map(|local| local.is_some()).unwrap_or(false)
    }

    pub(crate) fn local_username(&self) -> Option<String> {
        if self.mode() != AuthMode::Local { return None; }
        self.local.read().ok()?.as_ref().map(|local| local.username.clone())
    }

    pub(crate) fn oidc_configured(&self) -> bool {
        self.oidc.read().map(|oidc| oidc.is_some()).unwrap_or(false)
    }

    pub(crate) fn oidc_enabled(&self) -> bool {
        self.mode() == AuthMode::Oidc && self.oidc_configured()
    }

    pub(crate) fn oidc_auto_redirect(&self) -> bool {
        self.oidc_enabled() && self.oidc.read().map(|oidc| oidc.as_ref().is_some_and(|value| value.auto_redirect)).unwrap_or(false)
    }

    pub(crate) fn oidc_settings(&self) -> Option<OidcSettings> {
        self.oidc.read().ok()?.as_ref().map(|oidc| OidcSettings {
            issuer_url: oidc.issuer_url.clone(),
            client_id: oidc.client_id.clone(),
            redirect_url: oidc.redirect_url.clone(),
            auto_redirect: oidc.auto_redirect,
            allowed_subjects: oidc.allowed_subjects.clone(),
        })
    }

    pub(crate) fn oidc_secret_set(&self) -> bool {
        self.oidc.read().map(|oidc| oidc.as_ref().is_some_and(|value| !value.client_secret.is_empty())).unwrap_or(false)
    }

    pub(crate) fn configure_oidc(
        &self,
        database: &crate::db::Database,
        settings: Option<OidcSettings>,
        new_secret: Option<String>,
    ) -> Result<()> {
        let runtime = if let Some(settings) = &settings {
            settings.validate().map_err(anyhow::Error::msg)?;
            let secret = new_secret
                .filter(|value| !value.trim().is_empty())
                .or_else(|| self.oidc.read().ok()?.as_ref().map(|value| value.client_secret.clone()))
                .context("OIDC client secret is required")?;
            Some(OidcRuntime {
                issuer_url: settings.issuer_url.clone(),
                client_id: settings.client_id.clone(),
                client_secret: secret.trim().to_owned(),
                redirect_url: settings.redirect_url.clone(),
                auto_redirect: settings.auto_redirect,
                allowed_subjects: settings.allowed_subjects.clone(),
            })
        } else {
            None
        };

        database.save_auth_oidc_override(
            settings.as_ref(),
            runtime.as_ref().map(|value| value.client_secret.as_str()),
        )?;
        if runtime.is_none() && self.mode() == AuthMode::Oidc {
            self.set_mode(database, AuthMode::Local)?;
        }
        *self.oidc.write().map_err(|_| anyhow::anyhow!("OIDC configuration lock is unavailable"))? = runtime;
        Ok(())
    }

    pub(crate) fn local_login_valid(&self, username: &str, password: &str) -> bool {
        if self.mode() != AuthMode::Local { return false; }
        let Ok(local) = self.local.read() else { return false; };
        let Some(local) = local.as_ref() else { return false; };
        if username != local.username {
            return false;
        }
        pbkdf2::verify(
            pbkdf2::PBKDF2_HMAC_SHA256,
            NonZeroU32::new(PBKDF2_ITERATIONS).expect("nonzero PBKDF2 iterations"),
            &local.salt,
            password.as_bytes(),
            &local.hash,
        ).is_ok()
    }

    pub(crate) fn change_local_password(
        &self,
        database: &crate::db::Database,
        password: &str,
    ) -> Result<()> {
        ensure!(password.len() >= 12, "password must be at least 12 characters");
        let username = self.local_username().context("local authentication is unavailable")?;
        let credentials = LocalCredentials::new(&username, password)?;
        database.save_auth_credentials(&credentials.username, &credentials.salt, &credentials.hash)?;
        *self.local.write().map_err(|_| anyhow::anyhow!("local authentication lock is unavailable"))? = Some(credentials);
        Ok(())
    }


    pub(crate) fn session_identity(&self, headers: &HeaderMap) -> Option<(String, String)> {
        let mode = self.mode();
        if mode == AuthMode::None {
            return None;
        }
        cookie_value(headers, SESSION_COOKIE)
            .and_then(|token| self.verify_session(&token))
            .filter(|claims| {
                claims.auth_method == mode.as_str()
                    && self.session_generation.read().map(|generation| claims.generation == *generation).unwrap_or(false)
            })
            .map(|claims| (claims.username, claims.subject))
    }

    pub(crate) fn authenticated(&self, headers: &HeaderMap) -> bool {
        self.mode() == AuthMode::None || self.session_identity(headers).is_some()
    }

    pub(crate) fn session_cookie(&self, username: &str, subject: &str, mode: AuthMode) -> Result<String> {
        let token_id = random_token()?;
        let claims = SessionClaims {
            username: username.to_owned(),
            subject: subject.to_owned(),
            expires_at: crate::util::now_unix() + SESSION_TTL,
            token_id,
            auth_method: mode.as_str().to_owned(),
            generation: self.session_generation.read().map(|generation| *generation).unwrap_or(0),
        };
        let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims)?);
        let key = hmac::Key::new(hmac::HMAC_SHA256, &self.signing_secret);
        let signature = hmac::sign(&key, payload.as_bytes());
        Ok(format!(
            "{SESSION_COOKIE}={payload}.{}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_TTL}{}",
            URL_SAFE_NO_PAD.encode(signature.as_ref()),
            if self.cookie_secure { "; Secure" } else { "" },
        ))
    }

    pub(crate) fn clear_session_cookie(&self) -> String {
        format!(
            "{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{}",
            if self.cookie_secure { "; Secure" } else { "" },
        )
    }

    pub(crate) fn oidc_state_cookie(&self, state: &str) -> String {
        format!(
            "{OIDC_STATE_COOKIE}={state}; Path=/auth/oidc/callback; HttpOnly; SameSite=Lax; Max-Age={OIDC_FLOW_TTL}{}",
            if self.cookie_secure { "; Secure" } else { "" },
        )
    }

    pub(crate) fn clear_oidc_state_cookie(&self) -> String {
        format!(
            "{OIDC_STATE_COOKIE}=; Path=/auth/oidc/callback; HttpOnly; SameSite=Lax; Max-Age=0{}",
            if self.cookie_secure { "; Secure" } else { "" },
        )
    }

    pub(crate) fn oidc_state_from_headers(&self, headers: &HeaderMap) -> Option<String> {
        cookie_value(headers, OIDC_STATE_COOKIE)
    }

    fn verify_session(&self, token: &str) -> Option<SessionClaims> {
        let (payload, signature) = token.split_once('.')?;
        let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
        let key = hmac::Key::new(hmac::HMAC_SHA256, &self.signing_secret);
        hmac::verify(&key, payload.as_bytes(), &signature).ok()?;
        let bytes = URL_SAFE_NO_PAD.decode(payload).ok()?;
        let claims: SessionClaims = serde_json::from_slice(&bytes).ok()?;
        (claims.expires_at > crate::util::now_unix()).then_some(claims)
    }

    pub(crate) fn begin_oidc(&self, prompt_none: bool) -> Result<(String, OidcFlow)> {
        ensure!(self.mode() == AuthMode::Oidc, "OIDC is not the selected authentication method");
        let oidc = self.oidc.read()
            .map_err(|_| anyhow::anyhow!("OIDC configuration lock is unavailable"))?
            .clone()
            .context("OIDC is not configured")?;
        let discovery = self.discover(&oidc)?;
        let state = random_token()?;
        let nonce = random_token()?;
        let verifier = random_token()?;
        let challenge = URL_SAFE_NO_PAD.encode(digest(&SHA256, verifier.as_bytes()).as_ref());

        let mut parameters = vec![
            ("client_id", oidc.client_id.as_str()),
            ("redirect_uri", oidc.redirect_url.as_str()),
            ("response_type", "code"),
            ("scope", "openid profile email"),
            ("state", state.as_str()),
            ("nonce", nonce.as_str()),
            ("code_challenge", challenge.as_str()),
            ("code_challenge_method", "S256"),
        ];
        if prompt_none {
            parameters.push(("prompt", "none"));
        }
        let query = parameters.into_iter()
            .map(|(key, value)| format!("{}={}", form_encode(key), form_encode(value)))
            .collect::<Vec<_>>()
            .join("&");
        let separator = if discovery.authorization_endpoint.contains('?') { '&' } else { '?' };
        let url = format!("{}{separator}{query}", discovery.authorization_endpoint);

        Ok((url, OidcFlow {
            state,
            nonce,
            verifier,
            created_at: crate::util::now_unix(),
        }))
    }

    pub(crate) fn complete_oidc(&self, flow: OidcFlow, code: &str) -> Result<(String, String)> {
        let oidc = self.oidc.read()
            .map_err(|_| anyhow::anyhow!("OIDC configuration lock is unavailable"))?
            .clone()
            .context("OIDC is not configured")?;
        ensure!(
            crate::util::now_unix().saturating_sub(flow.created_at) <= OIDC_FLOW_TTL,
            "OIDC login session expired"
        );
        let discovery = self.discover(&oidc)?;
        let agent = http_agent();
        let body = [
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", oidc.redirect_url.as_str()),
            ("code_verifier", flow.verifier.as_str()),
        ].into_iter()
            .map(|(key, value)| format!("{}={}", form_encode(key), form_encode(value)))
            .collect::<Vec<_>>()
            .join("&");
        let authorization = format!(
            "Basic {}",
            STANDARD.encode(format!("{}:{}", form_encode(&oidc.client_id), form_encode(&oidc.client_secret)))
        );
        let mut response = agent.post(&discovery.token_endpoint)
            .header("Authorization", &authorization)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .send(body.as_bytes())
            .context("OIDC token exchange failed")?;
        let token_response: Value = response.body_mut().read_json()
            .context("invalid OIDC token response")?;
        let id_token = token_response["id_token"].as_str()
            .context("OIDC token response did not contain an ID token")?;
        let claims = self.validate_id_token(&oidc, &discovery, &flow, id_token)?;
        let subject = claims["sub"].as_str().context("OIDC subject is missing")?.to_owned();
        if !oidc.allowed_subjects.is_empty() && !oidc.allowed_subjects.iter().any(|allowed| allowed == &subject) {
            bail!("OIDC user is not allowed");
        }
        let username = claims["preferred_username"].as_str()
            .or_else(|| claims["email"].as_str())
            .unwrap_or(&subject)
            .to_owned();
        Ok((username, subject))
    }

    fn discover(&self, oidc: &OidcRuntime) -> Result<Discovery> {
        let url = format!("{}/.well-known/openid-configuration", oidc.issuer_url.trim_end_matches('/'));
        let mut response = http_agent().get(&url).call()
            .context("cannot discover OIDC provider")?;
        let metadata: Value = response.body_mut().read_json()
            .context("invalid OIDC discovery document")?;
        let issuer = metadata["issuer"].as_str().context("OIDC discovery document has no issuer")?;
        ensure!(issuer == oidc.issuer_url, "OIDC discovery issuer does not match configured issuer");

        let endpoint = |name: &str| -> Result<String> {
            let value = metadata[name].as_str().with_context(|| format!("OIDC discovery document has no {name}"))?;
            ensure!(is_http_url(value), "OIDC {name} must be an absolute HTTP(S) URL");
            Ok(value.to_owned())
        };

        Ok(Discovery {
            issuer: issuer.to_owned(),
            authorization_endpoint: endpoint("authorization_endpoint")?,
            token_endpoint: endpoint("token_endpoint")?,
            jwks_uri: endpoint("jwks_uri")?,
        })
    }

    fn validate_id_token(
        &self,
        oidc: &OidcRuntime,
        discovery: &Discovery,
        flow: &OidcFlow,
        token: &str,
    ) -> Result<Value> {
        let parts = token.split('.').collect::<Vec<_>>();
        ensure!(parts.len() == 3, "invalid OIDC ID token");
        let header: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[0])?)
            .context("invalid OIDC ID token header")?;
        let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[1])?)
            .context("invalid OIDC ID token claims")?;
        let signature_bytes = URL_SAFE_NO_PAD.decode(parts[2])?;
        let algorithm = header["alg"].as_str().context("OIDC ID token has no signing algorithm")?;
        ensure!(algorithm != "none", "unsigned OIDC ID tokens are not accepted");
        let kid = header["kid"].as_str();

        let mut response = http_agent().get(&discovery.jwks_uri).call()
            .context("cannot fetch OIDC signing keys")?;
        let jwks: Value = response.body_mut().read_json()
            .context("invalid OIDC JSON Web Key Set")?;
        let keys = jwks["keys"].as_array().context("OIDC JWKS has no keys")?;
        let matching = keys.iter().filter(|key| {
            let kid_matches = match (kid, key["kid"].as_str()) {
                (Some(expected), Some(actual)) => expected == actual,
                (None, _) => keys.len() == 1,
                _ => false,
            };
            let use_matches = key["use"].as_str().is_none_or(|value| value == "sig");
            let algorithm_matches = key["alg"].as_str().is_none_or(|value| value == algorithm);
            kid_matches && use_matches && algorithm_matches
        }).collect::<Vec<_>>();
        ensure!(matching.len() == 1, "no unique OIDC signing key matched the ID token");
        let jwk = matching[0];
        let signing_input = format!("{}.{}", parts[0], parts[1]);

        match algorithm {
            "RS256" => {
                ensure!(jwk["kty"] == "RSA", "OIDC signing key type does not match RS256");
                let n = URL_SAFE_NO_PAD.decode(jwk["n"].as_str().context("RSA JWK has no modulus")?)?;
                let e = URL_SAFE_NO_PAD.decode(jwk["e"].as_str().context("RSA JWK has no exponent")?)?;
                RsaPublicKeyComponents { n: &n, e: &e }
                    .verify(&RSA_PKCS1_2048_8192_SHA256, signing_input.as_bytes(), &signature_bytes)
                    .map_err(|_| anyhow::anyhow!("OIDC ID token signature verification failed"))?;
            }
            "ES256" => {
                ensure!(jwk["kty"] == "EC" && jwk["crv"] == "P-256", "OIDC signing key type does not match ES256");
                let x = URL_SAFE_NO_PAD.decode(jwk["x"].as_str().context("EC JWK has no x coordinate")?)?;
                let y = URL_SAFE_NO_PAD.decode(jwk["y"].as_str().context("EC JWK has no y coordinate")?)?;
                ensure!(x.len() == 32 && y.len() == 32, "invalid P-256 OIDC signing key");
                let mut point = Vec::with_capacity(65);
                point.push(4);
                point.extend_from_slice(&x);
                point.extend_from_slice(&y);
                UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, point)
                    .verify(signing_input.as_bytes(), &signature_bytes)
                    .map_err(|_| anyhow::anyhow!("OIDC ID token signature verification failed"))?;
            }
            "EdDSA" => {
                ensure!(jwk["kty"] == "OKP" && jwk["crv"] == "Ed25519", "OIDC signing key type does not match EdDSA");
                let key = URL_SAFE_NO_PAD.decode(jwk["x"].as_str().context("EdDSA JWK has no public key")?)?;
                ensure!(key.len() == 32, "invalid Ed25519 OIDC signing key");
                UnparsedPublicKey::new(&ED25519, key)
                    .verify(signing_input.as_bytes(), &signature_bytes)
                    .map_err(|_| anyhow::anyhow!("OIDC ID token signature verification failed"))?;
            }
            _ => bail!("unsupported OIDC ID token signing algorithm"),
        }

        ensure!(claims["iss"].as_str() == Some(discovery.issuer.as_str()), "OIDC ID token issuer does not match");
        ensure!(claims["nonce"].as_str() == Some(flow.nonce.as_str()), "OIDC ID token nonce does not match");
        let now = crate::util::now_unix();
        let expires_at = claims["exp"].as_u64().context("OIDC ID token has no expiration")?;
        ensure!(expires_at > now, "OIDC ID token has expired");
        if let Some(not_before) = claims["nbf"].as_u64() {
            ensure!(not_before <= now + 60, "OIDC ID token is not valid yet");
        }
        if let Some(issued_at) = claims["iat"].as_u64() {
            ensure!(issued_at <= now + 60, "OIDC ID token was issued in the future");
        }
        let audience_matches = match &claims["aud"] {
            Value::String(audience) => audience == &oidc.client_id,
            Value::Array(audiences) => audiences.iter().any(|audience| audience.as_str() == Some(&oidc.client_id)),
            _ => false,
        };
        ensure!(audience_matches, "OIDC ID token audience does not match");
        if claims["aud"].as_array().is_some_and(|audiences| audiences.len() > 1) {
            ensure!(claims["azp"].as_str() == Some(oidc.client_id.as_str()), "OIDC authorized party does not match");
        }
        if let Some(azp) = claims["azp"].as_str() {
            ensure!(azp == oidc.client_id, "OIDC authorized party does not match");
        }
        ensure!(
            claims["sub"].as_str().is_some_and(|subject| !subject.is_empty()),
            "OIDC ID token has no subject"
        );
        Ok(claims)
    }
}

fn cookie_value(headers: &HeaderMap, name: &str) -> Option<String> {
    headers.get(axum::http::header::COOKIE)?.to_str().ok()?
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find_map(|(key, value)| (key == name).then(|| value.to_owned()))
}

fn random_token() -> Result<String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes)
        .map_err(|_| anyhow::anyhow!("cannot generate authentication token"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn form_encode(value: &str) -> String {
    use std::fmt::Write;
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            write!(&mut encoded, "%{byte:02X}").expect("writing to a string cannot fail");
        }
    }
    encoded
}

fn http_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(15)))
        .max_redirects(0)
        .build()
        .into()
}

fn is_http_url(value: &str) -> bool {
    let Some((scheme, rest)) = value.split_once("://") else { return false; };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') || authority.chars().any(char::is_whitespace) {
        return false;
    }
    if scheme == "https" {
        return true;
    }
    if scheme != "http" {
        return false;
    }
    let host = if authority.starts_with('[') {
        authority.split(']').next().unwrap_or("")
    } else {
        authority.split(':').next().unwrap_or("")
    };
    matches!(host, "localhost" | "127.0.0.1" | "[::1]")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::header::COOKIE;

    fn test_database(dir: &std::path::Path) -> crate::db::Database {
        let database = crate::db::Database::new(dir.join("graine.sqlite3"));
        database.initialize().unwrap();
        database
    }

    #[test]
    fn local_credentials_are_hashed_and_sessions_are_signed() {
        let dir = std::env::temp_dir().join(format!(
            "graine-auth-{}-{}",
            std::process::id(),
            crate::util::now_unix()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let database = test_database(&dir);
        let secret = dir.join("session-secret");
        let password = dir.join("password");
        std::fs::write(&secret, "a-session-secret-with-at-least-thirty-two-bytes").unwrap();
        std::fs::write(&password, "correct horse battery staple\n").unwrap();

        let config = AuthConfig {
            enabled: None,
            mode: None,
            session_secret_file: Some(secret),
            cookie_secure: false,
            local: Some(LocalAuthConfig {
                username: "admin".into(),
                password_file: password,
            }),
            oidc: None,
        };
        let (auth, initial) = AuthRuntime::load(&config, &database).unwrap();
        assert!(initial.is_none());
        let auth = auth.unwrap();
        assert!(auth.local_login_valid("admin", "correct horse battery staple"));
        assert!(!auth.local_login_valid("admin", "wrong"));
        let cookie = auth.session_cookie("admin", "admin", AuthMode::Local).unwrap();
        let value = cookie.split(';').next().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(COOKIE, value.parse().unwrap());
        assert!(auth.authenticated(&headers));
        headers.insert(COOKIE, "graine_session=invalid".parse().unwrap());
        assert!(!auth.authenticated(&headers));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn configured_local_credentials_override_database_on_every_startup() {
        let dir = std::env::temp_dir().join(format!(
            "graine-auth-config-{}-{}",
            std::process::id(),
            crate::util::now_unix()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let database = test_database(&dir);
        let password_file = dir.join("password");
        std::fs::write(&password_file, "declarative password one\n").unwrap();

        let config = AuthConfig {
            enabled: None,
            mode: None,
            session_secret_file: None,
            cookie_secure: false,
            local: Some(LocalAuthConfig {
                username: "configured-admin".into(),
                password_file: password_file.clone(),
            }),
            oidc: None,
        };

        let (auth, initial) = AuthRuntime::load(&config, &database).unwrap();
        assert!(initial.is_none());
        let auth = auth.unwrap();
        assert!(auth.local_login_valid("configured-admin", "declarative password one"));
        auth.change_local_password(&database, "a password changed in the UI").unwrap();
        assert!(auth.local_login_valid("configured-admin", "a password changed in the UI"));

        std::fs::write(&password_file, "declarative password two\n").unwrap();
        let (auth, initial) = AuthRuntime::load(&config, &database).unwrap();
        assert!(initial.is_none());
        let auth = auth.unwrap();
        assert!(auth.local_login_valid("configured-admin", "declarative password two"));
        assert!(!auth.local_login_valid("configured-admin", "a password changed in the UI"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn first_start_generates_and_persists_an_admin_password() {
        let dir = std::env::temp_dir().join(format!(
            "graine-auth-first-start-{}-{}",
            std::process::id(),
            crate::util::now_unix()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let database = test_database(&dir);
        let (auth, initial) = AuthRuntime::load(&AuthConfig::default(), &database).unwrap();
        let (username, password) = initial.expect("first startup should generate credentials");
        assert_eq!(username, "admin");
        assert!(password.len() >= 40);
        let auth = auth.unwrap();
        assert!(auth.local_login_valid(&username, &password));
        auth.change_local_password(&database, "a much longer new password").unwrap();
        assert!(auth.local_login_valid(&username, "a much longer new password"));
        assert!(!auth.local_login_valid(&username, &password));

        let (auth, initial) = AuthRuntime::load(&AuthConfig::default(), &database).unwrap();
        assert!(initial.is_none());
        assert!(auth.unwrap().local_login_valid(&username, "a much longer new password"));
        std::fs::remove_dir_all(dir).unwrap();
    }


    #[test]
    fn configured_auth_mode_overrides_saved_mode_on_every_startup() {
        let dir = std::env::temp_dir().join(format!(
            "graine-auth-config-mode-{}-{}",
            std::process::id(),
            crate::util::now_unix()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let database = test_database(&dir);
        let client_secret_file = dir.join("oidc-client-secret");
        std::fs::write(&client_secret_file, "client-secret").unwrap();
        database.save_auth_mode(AuthMode::Local).unwrap();
        let saved_settings = OidcSettings {
            issuer_url: "https://old-id.example.org".into(),
            client_id: "old-client".into(),
            redirect_url: "https://old-graine.example.org/auth/oidc/callback".into(),
            auto_redirect: false,
            allowed_subjects: vec!["old-subject".into()],
        };
        database.save_auth_oidc_override(Some(&saved_settings), Some("old-client-secret")).unwrap();

        let config = AuthConfig {
            mode: Some(AuthMode::Oidc),
            oidc: Some(OidcConfig {
                issuer_url: "https://id.example.org".into(),
                client_id: "graine".into(),
                client_secret_file: Some(client_secret_file),
                redirect_url: "https://graine.example.org/auth/oidc/callback".into(),
                auto_redirect: true,
                allowed_subjects: vec!["subject-1".into()],
            }),
            ..AuthConfig::default()
        };
        assert!(config.validate().is_ok());

        let (auth, _) = AuthRuntime::load(&config, &database).unwrap();
        let auth = auth.unwrap();
        assert_eq!(auth.mode(), AuthMode::Oidc);
        assert!(auth.oidc_enabled());
        let settings = auth.oidc_settings().unwrap();
        assert_eq!(settings.issuer_url, "https://id.example.org");
        assert_eq!(settings.client_id, "graine");
        assert_eq!(settings.allowed_subjects, vec!["subject-1"]);
        assert_eq!(
            auth.oidc.read().unwrap().as_ref().unwrap().client_secret,
            "client-secret"
        );
        assert_eq!(database.auth_mode().unwrap(), Some(AuthMode::Oidc));

        auth.set_mode(&database, AuthMode::Local).unwrap();
        assert_eq!(database.auth_mode().unwrap(), Some(AuthMode::Local));

        let (reloaded, _) = AuthRuntime::load(&config, &database).unwrap();
        let reloaded = reloaded.unwrap();
        assert_eq!(reloaded.mode(), AuthMode::Oidc);
        assert!(reloaded.oidc_enabled());
        assert_eq!(reloaded.oidc_settings().unwrap().issuer_url, "https://id.example.org");
        assert_eq!(
            reloaded.oidc.read().unwrap().as_ref().unwrap().client_secret,
            "client-secret"
        );
        assert_eq!(database.auth_mode().unwrap(), Some(AuthMode::Oidc));

        let invalid = AuthConfig {
            mode: Some(AuthMode::Oidc),
            ..AuthConfig::default()
        };
        assert!(invalid.validate().is_err());

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn authentication_modes_are_exclusive_and_invalidate_old_sessions() {
        let dir = std::env::temp_dir().join(format!(
            "graine-auth-mode-{}-{}",
            std::process::id(),
            crate::util::now_unix()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let database = test_database(&dir);
        let (auth, initial) = AuthRuntime::load(&AuthConfig::default(), &database).unwrap();
        let (username, password) = initial.unwrap();
        let auth = auth.unwrap();

        let local_cookie = auth.session_cookie(&username, &username, AuthMode::Local).unwrap();
        let mut local_headers = HeaderMap::new();
        local_headers.insert(COOKIE, local_cookie.split(';').next().unwrap().parse().unwrap());
        assert!(auth.authenticated(&local_headers));
        let current_identity = auth.session_identity(&local_headers).unwrap();

        let oidc = OidcSettings {
            issuer_url: "https://id.example.org".into(),
            client_id: "graine".into(),
            redirect_url: "https://graine.example.org/auth/oidc/callback".into(),
            auto_redirect: false,
            allowed_subjects: vec![],
        };
        auth.configure_oidc(&database, Some(oidc), Some("client-secret".into())).unwrap();
        auth.set_mode(&database, AuthMode::Oidc).unwrap();
        assert_eq!(auth.mode(), AuthMode::Oidc);
        assert!(!auth.local_login_valid(&username, &password));
        assert!(!auth.authenticated(&local_headers));

        let renewed_cookie = auth.session_cookie(&current_identity.0, &current_identity.1, AuthMode::Oidc).unwrap();
        let mut renewed_headers = HeaderMap::new();
        renewed_headers.insert(COOKIE, renewed_cookie.split(';').next().unwrap().parse().unwrap());
        assert!(auth.authenticated(&renewed_headers));

        let oidc_cookie = auth.session_cookie("oidc-user", "subject-1", AuthMode::Oidc).unwrap();
        let mut oidc_headers = HeaderMap::new();
        oidc_headers.insert(COOKIE, oidc_cookie.split(';').next().unwrap().parse().unwrap());
        assert!(auth.authenticated(&oidc_headers));

        let (reloaded, _) = AuthRuntime::load(&AuthConfig::default(), &database).unwrap();
        assert_eq!(reloaded.unwrap().mode(), AuthMode::Oidc);

        auth.set_mode(&database, AuthMode::None).unwrap();
        assert!(auth.authenticated(&HeaderMap::new()));
        auth.set_mode(&database, AuthMode::Local).unwrap();
        assert!(!auth.authenticated(&oidc_headers));
        assert!(!auth.authenticated(&local_headers));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn oidc_settings_and_secret_persist_and_can_be_disabled() {
        let legacy = serde_json::json!({
            "issuer_url": "https://id.example.org",
            "client_id": "graine",
            "redirect_url": "https://graine.example.org/auth/oidc/callback",
            "allowed_subjects": []
        });
        let legacy: OidcSettings = serde_json::from_value(legacy).unwrap();
        assert!(!legacy.auto_redirect);

        let dir = std::env::temp_dir().join(format!(
            "graine-auth-oidc-{}-{}",
            std::process::id(),
            crate::util::now_unix()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let database = test_database(&dir);
        let (auth, _) = AuthRuntime::load(&AuthConfig::default(), &database).unwrap();
        let auth = auth.unwrap();
        let settings = OidcSettings {
            issuer_url: "https://id.example.org".into(),
            client_id: "graine".into(),
            redirect_url: "https://graine.example.org/auth/oidc/callback".into(),
            auto_redirect: true,
            allowed_subjects: vec!["subject-1".into()],
        };

        assert!(!auth.oidc_auto_redirect());
        auth.configure_oidc(&database, Some(settings.clone()), Some("client-secret".into())).unwrap();
        assert!(auth.oidc_configured());
        assert!(!auth.oidc_enabled());
        auth.set_mode(&database, AuthMode::Oidc).unwrap();
        assert!(auth.oidc_enabled());
        assert_eq!(auth.oidc_settings().unwrap().issuer_url, settings.issuer_url);
        assert!(auth.oidc_secret_set());

        let (reloaded, initial) = AuthRuntime::load(&AuthConfig::default(), &database).unwrap();
        assert!(initial.is_none());
        let reloaded = reloaded.unwrap();
        assert!(reloaded.oidc_enabled());
        assert!(reloaded.oidc_auto_redirect());
        assert_eq!(reloaded.oidc_settings().unwrap().allowed_subjects, settings.allowed_subjects);
        assert_eq!(database.auth_oidc_client_secret().unwrap().as_deref(), Some("client-secret"));

        reloaded.configure_oidc(&database, None, None).unwrap();
        assert_eq!(reloaded.mode(), AuthMode::Local);
        assert!(!reloaded.oidc_configured());
        assert!(!reloaded.oidc_enabled());
        assert!(!reloaded.oidc_auto_redirect());
        assert!(database.auth_oidc_client_secret().unwrap().is_none());

        let (reloaded, _) = AuthRuntime::load(&AuthConfig::default(), &database).unwrap();
        let reloaded = reloaded.unwrap();
        assert_eq!(reloaded.mode(), AuthMode::Local);
        assert!(!reloaded.oidc_enabled());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn authentication_is_enabled_by_default_and_can_be_disabled() {
        assert!(AuthConfig::default().enabled());
        assert!(AuthConfig::default().validate().is_ok());
        let config = AuthConfig { enabled: Some(false), ..AuthConfig::default() };
        assert!(!config.enabled());
        assert!(config.validate().is_ok());
    }
}
