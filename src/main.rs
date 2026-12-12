mod analytics;
mod autobrr;
mod config;
mod dashboard;
mod db;
mod engine;
mod model;
mod qbittorrent;
mod server;
mod storage;
mod util;

use anyhow::{Context, Result, bail};
use config::Config;
use db::Database;
use std::{env, fs, path::PathBuf, time::Instant};
use tracing_subscriber::EnvFilter;

const DEFAULT_CONFIG_PATH: &str = "/etc/graine/config.toml";

struct Cli {
    config_path: PathBuf,
    once: bool,
    dry: bool,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let cli = parse_args()?;
    let config = Config::load(&cli.config_path)?;

    let database = Database::new(config.database_path.clone());
    database.initialize()?;

    if cli.once {
        let mode = if config.fixture_path.is_some() { "fixture" }
            else if config.dry_run || cli.dry { "dry" } else { "live" };
        let record_id = database.begin_management_run("once", mode, util::now_unix())?;
        let start = Instant::now();
        let result = (|| {
            let password = if config.fixture_path.is_some() {
                None
            } else {
                Some(load_password(&config, &database)?)
            };
            engine::run_management_cycle(&config, &database, password.as_deref(), cli.dry)
        })();
        if let Err(error) = database.finish_management_run(
            record_id, start.elapsed().as_millis() as u64, &result,
        ) {
            tracing::error!(error = %error, "cannot record one-shot cycle");
        }
        let dashboard = result?;
        if dashboard.run.result == "over_limit" {
            std::process::exit(2);
        }
        return Ok(());
    }

    server::run(config, cli.config_path, database, cli.dry).await
}

pub(crate) fn load_password(config: &Config, database: &Database) -> Result<String> {
    let password = match &config.password_file {
        Some(path) => fs::read_to_string(path)
            .with_context(|| format!("cannot read qBittorrent password file {}", path.display()))?
            .trim_end_matches(['\r', '\n']).to_owned(),
        None => database.qbittorrent_password()?
            .context("qBittorrent password is missing; set it in Settings")?,
    };
    if password.is_empty() {
        bail!("qBittorrent password is empty");
    }
    Ok(password)
}

fn parse_args() -> Result<Cli> {
    let mut cli = Cli {
        config_path: PathBuf::from(DEFAULT_CONFIG_PATH),
        once: false,
        dry: false,
    };
    let mut args = env::args().skip(1);
    let mut positional_config_seen = false;

    while let Some(argument) = args.next() {
        match argument.as_str() {
            "--config" => {
                cli.config_path = PathBuf::from(
                    args.next()
                        .context("--config requires a path")?,
                );
            }
            "--once" => cli.once = true,
            "--dry" => cli.dry = true,
            "--help" | "-h" => {
                println!(
                    "Usage: graine [--config PATH] [--once] [--dry]\n\n\
                     Defaults to {DEFAULT_CONFIG_PATH}. Without --once, starts the web server\n\
                     and runs the management cycle immediately, then every interval_seconds.\n\
                     --dry forces scheduled cycles to preview without deleting or persisting state.\n\
                     Configure fixture_path to run against a local read-only qBittorrent snapshot."
                );
                std::process::exit(0);
            }
            value if value.starts_with('-') => bail!("unknown option: {value}"),
            value if !positional_config_seen => {
                // Preserve the previous `graine config.toml [--dry]` invocation as a convenience.
                cli.config_path = PathBuf::from(value);
                positional_config_seen = true;
            }
            value => bail!("unexpected argument: {value}"),
        }
    }

    Ok(cli)
}

#[cfg(test)]
mod password_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn password_storage_is_sqlite_and_file_configuration_wins() {
        let mut config: Config = toml::from_str(r#"
            qbittorrent_address = "http://localhost:8080"
            disk_path = "/data"
            managed_categories = ["radarr"]
        "#).unwrap();
        let dir = env::temp_dir().join(format!("graine-password-test-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir(&dir).unwrap();
        config.database_path = dir.join("db.sqlite3");
        let database = Database::new(config.database_path.clone());
        database.initialize().unwrap();
        assert!(load_password(&config, &database).is_err());
        database.set_qbittorrent_password("first").unwrap();
        assert_eq!(load_password(&config, &database).unwrap(), "first");
        assert_eq!(fs::metadata(&config.database_path).unwrap().permissions().mode() & 0o777, 0o600);
        database.set_qbittorrent_password("replacement").unwrap();
        assert_eq!(load_password(&config, &database).unwrap(), "replacement");
        let managed = dir.join("secret");
        fs::write(&managed, "external\n").unwrap();
        config.password_file = Some(managed);
        assert_eq!(load_password(&config, &database).unwrap(), "external");
        config.password_file = None;
        database.set_qbittorrent_password("").unwrap();
        assert!(load_password(&config, &database).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
