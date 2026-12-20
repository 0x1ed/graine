use serde::{Deserialize, Serialize};
use std::path::PathBuf;

fn default_username() -> String {
    "admin".to_string()
}

fn default_high() -> f64 {
    0.85
}

fn default_low() -> f64 {
    0.80
}

fn default_grace() -> u64 {
    7
}

fn default_interval_seconds() -> u64 {
    60 * 60
}

fn default_apply() -> bool {
    true
}

fn default_listen() -> String {
    "127.0.0.1:3000".to_string()
}

fn default_database_path() -> PathBuf {
    PathBuf::from("/var/lib/graine/graine.sqlite3")
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Theme {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Palette {
    #[default]
    Ink,
    Plum,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct Preferences {
    pub(crate) hide_public_trackers: Option<bool>,
    pub(crate) theme: Option<Theme>,
    pub(crate) palette: Option<Palette>,
    pub(crate) apply: Option<bool>,
    pub(crate) interval_seconds: Option<u64>,
    pub(crate) grace_days: Option<u64>,
    pub(crate) high_watermark: Option<f64>,
    pub(crate) low_watermark: Option<f64>,
    pub(crate) managed_categories: Option<Vec<String>>,
    pub(crate) qbittorrent_address: Option<String>,
    pub(crate) username: Option<String>,
    pub(crate) disk_path: Option<String>,
}

impl Preferences {
    pub(crate) fn apply(&self, config: &mut Config) {
        if let Some(value) = self.palette { config.palette = value; }
        if let Some(value) = self.theme { config.theme = value; }
        if let Some(value) = self.hide_public_trackers { config.hide_public_trackers = value; }
        if let Some(value) = &self.qbittorrent_address { config.qbittorrent.address.clone_from(value); }
        if let Some(value) = &self.username { config.qbittorrent.username.clone_from(value); }
        if let Some(value) = &self.disk_path { config.disk_path.clone_from(value); }
        if let Some(value) = self.interval_seconds { config.interval_seconds = value; }
        if let Some(value) = self.apply { config.apply = value; }
        if let Some(value) = self.grace_days { config.grace_days = value; }
        if let Some(value) = self.high_watermark { config.high_watermark = value; }
        if let Some(value) = self.low_watermark { config.low_watermark = value; }
        if let Some(value) = &self.managed_categories { config.managed_categories.clone_from(value); }
    }
}

/// A logical private-tracker group. Multiple announce hosts can share one dashboard identity.
#[derive(Clone, Deserialize)]
pub(crate) struct TrackerGroup {
    pub(crate) name: String,
    pub(crate) hosts: Vec<String>,
}

#[derive(Clone, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct QbittorrentConfig {
    pub(crate) address: String,
    pub(crate) username: String,
    pub(crate) password_file: Option<PathBuf>,
}
impl Default for QbittorrentConfig {
    fn default() -> Self { Self { address: "http://127.0.0.1:8080".into(), username: default_username(), password_file: None } }
}
#[derive(Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct IntegrationConfig {
    pub(crate) address: String,
    pub(crate) api_key_file: Option<PathBuf>,
    pub(crate) filter_ids: Option<Vec<u64>>,
}
fn default_webhook_address() -> String { "http://127.0.0.1:3000".into() }

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Config {
    #[serde(default)]
    pub(crate) trackers: Vec<TrackerGroup>,
    #[serde(default)]
    pub(crate) tracker_aliases: std::collections::HashMap<String, String>,
    #[serde(default)]
    pub(crate) hide_public_trackers: bool,
    #[serde(default)]
    pub(crate) theme: Theme,
    #[serde(default)]
    pub(crate) palette: Palette,
    #[serde(default)]
    pub(crate) qbittorrent: QbittorrentConfig,
    #[serde(default)]
    pub(crate) autobrr: IntegrationConfig,
    #[serde(default)]
    pub(crate) sonarr: IntegrationConfig,
    #[serde(default)]
    pub(crate) radarr: IntegrationConfig,
    #[serde(default = "default_webhook_address")]
    pub(crate) webhook_address: String,
    /// Filesystem containing downloads and the media library.
    pub(crate) disk_path: String,
    /// Start evicting above this fraction of filesystem usage.
    #[serde(default = "default_high")]
    pub(crate) high_watermark: f64,
    /// Stop evicting once filesystem usage reaches this fraction.
    #[serde(default = "default_low")]
    pub(crate) low_watermark: f64,
    /// One grace period shared by every managed torrent category.
    #[serde(default = "default_grace")]
    pub(crate) grace_days: u64,
    /// qBittorrent categories managed by Graine. A category's `.cross` variant is included too.
    pub(crate) managed_categories: Vec<String>,

    /// Management cycle period. Defaults to one hour.
    #[serde(default = "default_interval_seconds")]
    pub(crate) interval_seconds: u64,
    /// Axum bind address.
    #[serde(default = "default_listen")]
    pub(crate) listen: String,
    /// SQLite database path.
    #[serde(default = "default_database_path")]
    pub(crate) database_path: PathBuf,
    #[serde(default = "default_apply")]
    pub(crate) apply: bool,
    #[serde(default)]
    pub(crate) fixture_path: Option<PathBuf>,
    /// Directory containing Vite's production build. In development Vite serves the frontend.
    #[serde(default = "default_web_dir")]
    pub(crate) web_dir: PathBuf,
}

fn default_web_dir() -> PathBuf {
    PathBuf::from("web/dist")
}

impl Config {
    pub(crate) fn load(path: &std::path::Path) -> anyhow::Result<Self> {
        use anyhow::Context;
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("cannot read config {}", path.display()))?;
        let config: Self = toml::from_str(&text)
            .with_context(|| format!("invalid TOML config {}", path.display()))?;
        config.validate().map_err(anyhow::Error::msg)?;
        Ok(config)
    }

    pub(crate) fn reload(&self, path: &std::path::Path) -> anyhow::Result<Self> {
        Ok(Self {
            listen: self.listen.clone(),
            database_path: self.database_path.clone(),
            web_dir: self.web_dir.clone(),
            fixture_path: self.fixture_path.clone(),
            ..Self::load(path)?
        })
    }

    pub(crate) fn validate(&self) -> Result<(), String> {
        if self.low_watermark >= self.high_watermark
            || !(0.0..=1.0).contains(&self.low_watermark)
            || !(0.0..=1.0).contains(&self.high_watermark)
        {
            return Err("need 0 <= low_watermark < high_watermark <= 1".to_string());
        }

        if self.managed_categories.is_empty() {
            return Err("managed_categories must contain at least one qBittorrent category".to_string());
        }

        if self
            .managed_categories
            .iter()
            .any(|category| category.trim().is_empty())
        {
            return Err("managed_categories cannot contain empty names".to_string());
        }

        if self.interval_seconds == 0 {
            return Err("interval_seconds must be greater than zero".to_string());
        }

        if !self.listen.rsplit_once(':').is_some_and(|(host, port)| {
            !host.is_empty() && !host.chars().any(char::is_whitespace) && port.parse::<u16>().is_ok()
        }) {
            return Err("Listen address must contain a host and port".to_string());
        }

        if self.qbittorrent.username.trim().is_empty() {
            return Err("username cannot be empty".to_string());
        }

        if !self.qbittorrent.address.split_once("://").is_some_and(|(scheme, rest)| {
            matches!(scheme, "http" | "https") && !rest.is_empty() && !rest.chars().any(char::is_whitespace)
        }) {
            return Err("qBittorrent address must start with http:// or https://".to_string());
        }

        for address in [&self.webhook_address, &self.autobrr.address, &self.sonarr.address, &self.radarr.address] {
            if !address.is_empty() && !address.split_once("://").is_some_and(|(scheme, rest)| matches!(scheme, "http" | "https") && !rest.is_empty() && !rest.chars().any(char::is_whitespace)) { return Err("Invalid integration address".into()); }
        }
        if self.sonarr.filter_ids.is_some() || self.radarr.filter_ids.is_some() { return Err("filter_ids is only supported for Autobrr".into()); }
        if self.webhook_address.is_empty() { return Err("Webhook address is required".into()); }
        if self.disk_path.trim().is_empty() {
            return Err("disk_path cannot be empty".to_string());
        }

        Ok(())
    }
}

pub(crate) fn base_category(category: &str) -> &str {
    category.strip_suffix(".cross").unwrap_or(category)
}

pub(crate) fn is_managed_category(cfg: &Config, category: &str) -> bool {
    let base = base_category(category);
    cfg.managed_categories
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(base))
}

pub(crate) fn tracker_host(tracker: &str) -> String {
    let without_scheme = tracker
        .split_once("://")
        .map_or(tracker, |(_, rest)| rest);
    let authority = without_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or(without_scheme)
        .rsplit('@')
        .next()
        .unwrap_or("");
    let host = if authority.starts_with('[') {
        authority
            .find(']')
            .map_or(authority, |end| &authority[..=end])
    } else {
        authority.split(':').next().unwrap_or(authority)
    };

    if host.is_empty() {
        "unknown".to_string()
    } else {
        host.to_ascii_lowercase()
    }
}

pub(crate) fn tracker_group<'a>(cfg: &'a Config, tracker: &str) -> Option<&'a TrackerGroup> {
    let host = tracker_host(tracker);

    cfg.trackers.iter().find(|group| {
        group
            .hosts
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(&host))
    })
}

pub(crate) fn tracker_domain(tracker: &str) -> String {
    let host = tracker_host(tracker);
    if host.parse::<std::net::IpAddr>().is_ok() { return host; }
    psl::domain_str(&host).unwrap_or(&host).to_owned()
}

pub(crate) fn known_public_tracker(host: &str) -> bool {
    static PUBLIC: std::sync::OnceLock<std::collections::HashSet<String>> = std::sync::OnceLock::new();
    let domains = PUBLIC.get_or_init(|| include_str!("public-trackers.txt").lines()
        .filter(|line| !line.is_empty() && !line.starts_with('#')).map(tracker_domain).collect());
    domains.contains(&tracker_domain(host))
}

pub(crate) fn is_public(private: Option<bool>, tracker: &str, domains: &[String]) -> bool {
    match private {
        Some(value) => !value,
        None => tracker == "public" || known_public_tracker(tracker) || domains.iter().any(|host| known_public_tracker(host)),
    }
}

pub(crate) fn tracker_key(torrent: &crate::model::Torrent) -> String {
    if torrent.is_private == Some(false) {
        return "public".into();
    }
    torrent.tracker_domains.iter().map(|host| tracker_host(host))
        .filter(|host| host != "unknown").min()
        .unwrap_or_else(|| tracker_host(&torrent.tracker))
}

pub(crate) fn default_tracker_label(tracker: &str) -> Option<&'static str> {
    let domain = tracker_domain(tracker);
    match domain.as_str() {
        "speedapp.io" | "speedapp.to" | "speedappio.org" => Some("SpeedApp"),
        _ => None,
    }
}

pub(crate) fn tracker_label(cfg: &Config, tracker: &str) -> String {
    let host = tracker_host(tracker);
    if host == "public" { return "Public".into(); }
    let domain = tracker_domain(&host);
    cfg.tracker_aliases.get(&host).or_else(|| cfg.tracker_aliases.get(&domain)).cloned()
        .or_else(|| tracker_group(cfg, &host).or_else(|| tracker_group(cfg, &domain)).map(|g| g.name.clone()))
        .or_else(|| default_tracker_label(&host).map(str::to_owned))
        .unwrap_or(domain)
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn primary_tracker_is_independent_of_active_announce() {
        let mut torrent: crate::model::Torrent = serde_json::from_value(serde_json::json!({
            "hash": "hash", "name": "torrent", "category": "autobrr", "save_path": "/data",
            "progress": 1.0, "seeding_time": 0, "added_on": 0, "last_activity": 0,
            "uploaded": 0, "downloaded": 0, "tracker": "https://tk.c411.tw/announce",
            "private": true, "tracker_domains": ["tk.c411.tw", "c411.org"]
        })).unwrap();
        assert_eq!(tracker_key(&torrent), "c411.org");
        torrent.tracker = "https://c411.org/announce".into();
        torrent.tracker_domains.reverse();
        assert_eq!(tracker_key(&torrent), "c411.org");
        torrent.is_private = Some(false);
        assert_eq!(tracker_key(&torrent), "public");
        torrent.is_private = None;
        torrent.tracker_domains.clear();
        assert_eq!(tracker_key(&torrent), "c411.org");
    }

    #[test]
    fn groups_are_display_only() {
        let cfg: Config = toml::from_str(r#"
            qbittorrent.address = "http://localhost:8080"
            disk_path = "/data"
            managed_categories = ["radarr"]
            [[trackers]]
            name = "C411"
            hosts = ["c411.org", "tk.c411.tw"]
        "#).unwrap();
        assert_eq!(tracker_label(&cfg, "c411.org"), "C411");
        assert_eq!(tracker_label(&cfg, "tk.c411.tw"), "C411");
        assert_eq!(cfg.qbittorrent.address, "http://localhost:8080");
        let old_preferences: Preferences = serde_json::from_str(r#"{"show_all_runs":true,"grace_days":5}"#).unwrap();
        assert_eq!(old_preferences.grace_days, Some(5));
    }

    #[test]
    fn runtime_preferences_reset_to_file_defaults() {
        let base: Config = toml::from_str(r#"
            qbittorrent.address = "http://localhost:8080"
            disk_path = "/data"
            managed_categories = ["radarr"]
            theme = "dark"
            hide_public_trackers = true
            grace_days = 7
        "#).unwrap();
        let mut effective = base.clone();
        let patch: Preferences = serde_json::from_str(r#"{"theme":"light","hide_public_trackers":false,"grace_days":3,"disk_path":"/other"}"#).unwrap();
        patch.apply(&mut effective);
        assert!(matches!(effective.theme, Theme::Light));
        assert!(!effective.hide_public_trackers);
        assert_eq!(effective.grace_days, 3);
        assert_eq!(effective.disk_path, "/other");
        let path = std::env::temp_dir().join(format!("graine-reset-test-{}.toml", std::process::id()));
        std::fs::write(&path, r#"
            qbittorrent.address = "http://localhost:8080"
            disk_path = "/new-data"
            managed_categories = ["radarr"]
            theme = "dark"
            hide_public_trackers = true
            grace_days = 7
            listen = "127.0.0.1:9999"
        "#).unwrap();
        let restarted = effective.reload(&path).unwrap();
        std::fs::remove_file(path).unwrap();
        assert_eq!(restarted.disk_path, "/new-data");
        assert_eq!(restarted.listen, effective.listen);
        assert!(matches!(restarted.theme, Theme::Dark));
        assert!(restarted.hide_public_trackers);
        assert_eq!(restarted.grace_days, 7);
    }

    #[test]
    fn speedapp_domains_share_a_default_tracker_label() {
        let config: Config = toml::from_str(r#"
            qbittorrent.address = "http://localhost:8080"
            disk_path = "/data"
            managed_categories = ["radarr"]
        "#).unwrap();

        for host in [
            "speedapp.io",
            "ramjet.speedapp.io",
            "speedapp.to",
            "ramjet.speedapp.to",
            "speedappio.org",
            "ramjet.speedappio.org",
        ] {
            assert_eq!(tracker_label(&config, host), "SpeedApp", "{host}");
        }
    }

    #[test]
    fn public_list_only_fills_missing_privacy() {
        assert!(is_public(None, "stealth.si", &[]));
        assert!(is_public(None, "torrent.eu.org", &[]));
        assert!(!is_public(Some(true), "stealth.si", &[]));
        assert!(is_public(Some(false), "private.example.org", &[]));
        assert!(!is_public(None, "c411.org", &[]));
    }

    #[test]
    fn old_url_key_is_not_supported() {
        let config = toml::from_str::<Config>(r#"
            url = "http://localhost:8080"
            disk_path = "/data"
            managed_categories = ["radarr"]
        "#);
        assert!(config.is_err());
    }

    #[test]
    fn username_can_be_configured() {
        let config: Config = toml::from_str(
            r#"
            qbittorrent.address = "http://localhost:8080"
            qbittorrent.username = "qb-user"
            disk_path = "/data"
            managed_categories = ["radarr"]
            "#,
        )
        .unwrap();
        assert_eq!(config.qbittorrent.username, "qb-user");
    }

    #[test]
    fn management_interval_defaults_to_one_hour() {
        let config: Config = toml::from_str(
            r#"
            qbittorrent.address = "http://localhost:8080"
            disk_path = "/data/shared"
            managed_categories = ["radarr"]
            "#,
        )
        .expect("minimal config should deserialize with defaults");

        assert_eq!(config.interval_seconds, 3600);
        assert!(config.apply);
        assert_eq!(config.qbittorrent.username, "admin");
    }
}
