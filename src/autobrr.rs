use crate::{config::{Config, tracker_label}, db::Database, model::{AnalyticsState, Torrent}, util::{DAY_IN_SEC, now_unix}};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub(crate) struct Release {
    pub(crate) indexer: String,
    pub(crate) size: u64,
    pub(crate) resolution: String,
    pub(crate) source: String,
    pub(crate) codec: String,
    pub(crate) hdr: String,
    pub(crate) media_type: String,
    pub(crate) category: String,
    pub(crate) language: String,
    pub(crate) year: u64,
    pub(crate) seeders: Option<u64>,
    pub(crate) leechers: Option<u64>,
    pub(crate) freeleech: bool,
    pub(crate) freeleech_percent: u8,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Acquisition {
    pub(crate) hash: String,
    pub(crate) received_at: u64,
    pub(crate) origin: String,
    pub(crate) discount: u8,
    pub(crate) release: Option<Release>,
    pub(crate) added_on: Option<u64>,
    pub(crate) tracker: Option<String>,
    pub(crate) net_at_7d: Option<i64>,
}

#[derive(Deserialize)]
pub(crate) struct AutobrrWebhook {
    hash: String,
    #[serde(flatten)]
    release: Release,
}

fn acquisition(hash: &str, origin: &str, discount: u8, release: Option<Release>) -> Result<Acquisition> {
    let hash = hash.trim().to_ascii_lowercase();
    ensure!((hash.len() == 40 || hash.len() == 64) && hash.bytes().all(|b| b.is_ascii_hexdigit()), "invalid torrent hash");
    ensure!(discount <= 100, "invalid freeleech percentage");
    Ok(Acquisition { hash, received_at: now_unix(), origin: origin.into(), discount, release, added_on: None, tracker: None, net_at_7d: None })
}

pub(crate) fn from_autobrr(payload: AutobrrWebhook) -> Result<Acquisition> {
    let release = payload.release;
    let discount = if release.freeleech_percent > 0 { release.freeleech_percent } else if release.freeleech { 100 } else { 0 };
    acquisition(&payload.hash, "autobrr", discount, Some(release))
}

fn arr_discount(flags: &Value) -> u8 {
    // The *arr webhook sends the enum names, not a Torznab bitmask.
    let names = match flags {
        Value::Array(values) => values.iter().filter_map(Value::as_str).collect::<Vec<_>>(),
        Value::String(value) => value.split(',').map(str::trim).collect(),
        _ => Vec::new(),
    };
    names.into_iter().map(|name| match name.to_ascii_lowercase().as_str() {
        "freeleech" | "g_freeleech" => 100,
        "freeleech75" | "g_freeleech75" => 25,
        "halfleech" | "g_halfleech" => 50,
        "freeleech25" | "g_freeleech25" => 75,
        _ => 0,
    }).max().unwrap_or(0)
}

pub(crate) fn from_arr(origin: &str, payload: &Value) -> Result<Option<Acquisition>> {
    let event = payload.get("eventType").and_then(Value::as_str).unwrap_or_default();
    if event == "Test" { return Ok(None); }
    ensure!(event == "Grab", "expected Grab event");
    let client = payload.get("downloadClientType").and_then(Value::as_str).unwrap_or_default();
    if !client.eq_ignore_ascii_case("qBittorrent") { return Ok(None); }
    let hash = payload.get("downloadId").and_then(Value::as_str).unwrap_or_default();
    let flags = payload.pointer("/release/indexerFlags").unwrap_or(&Value::Null);
    acquisition(hash, origin, arr_discount(flags), None).map(Some)
}

pub(crate) fn charged(downloaded: u64, discount: u8) -> u64 {
    (u128::from(downloaded) * u128::from(100 - discount.min(100)) / 100) as u64
}

pub(crate) fn observe(db: &Database, torrents: &[Torrent], previous: &AnalyticsState, interval: u64) -> Result<()> {
    let now = now_unix();
    let torrents: std::collections::HashMap<_, _> = torrents.iter().map(|t| (t.hash.to_ascii_lowercase(), t)).collect();
    for mut record in db.load_acquisitions()? {
        if record.added_on.is_some() && (record.release.is_none() || record.net_at_7d.is_some()) { continue; }
        let Some(torrent) = torrents.get(&record.hash) else { continue };
        if torrent.is_cross() { continue; }
        let mut changed = false;
        if record.added_on.is_none() {
            // Reject duplicate notifications about an existing torrent, and never match by name.
            if torrent.added_on.abs_diff(record.received_at) > 600 || torrent.added_on == 0 { continue; }
            record.added_on = Some(torrent.added_on);
            changed = true;
            record.tracker = Some(crate::config::tracker_key(torrent));
        }
        if record.added_on != Some(torrent.added_on) { continue; }
        let tracker = crate::config::tracker_key(torrent);
        if record.tracker.as_deref() != Some(tracker.as_str()) && tracker != "unknown" {
            record.tracker = Some(tracker);
            changed = true;
        }
        if record.release.is_some() && record.net_at_7d.is_none() {
            let cutoff = torrent.added_on.saturating_add(7 * DAY_IN_SEC);
            if now >= cutoff {
                let sample = if now == cutoff { Some((torrent.uploaded, torrent.downloaded)) } else {
                    previous.torrents.get(&torrent.hash).filter(|p| p.added_on == torrent.added_on && p.last_seen_at <= cutoff && cutoff - p.last_seen_at <= interval && now - cutoff <= interval)
                        .map(|p| (p.last_uploaded_counter, p.last_downloaded_counter))
                };
                if let Some((up, down)) = sample {
                    record.net_at_7d = i64::try_from(i128::from(up) - i128::from(charged(down, record.discount))).ok();
                    changed = true;
                }
            }
        }
        if changed { db.update_acquisition(&record)?; }
    }
    Ok(())
}

pub(crate) fn report(cfg: &Config, db: &Database) -> Result<Value> {
    let analytics = db.load_analytics()?;
    let acquisitions: Vec<_> = db.load_acquisitions()?.into_iter().filter_map(|record| {
        let tracker = record.tracker?;
        let tracker = analytics.torrents.get(&record.hash).filter(|t| Some(t.added_on) == record.added_on)
            .map(|t| if crate::config::is_public(t.is_private, &t.tracker, &t.tracker_domains) { "public".to_owned() } else { t.tracker.clone() }).unwrap_or(tracker);
        let release = record.release?;
        let mut row = serde_json::to_value(release).ok()?;
        row["indexer"] = json!(tracker_label(cfg, &tracker));
        row["net_at_7d"] = json!(record.net_at_7d);
        Some(row)
    }).collect();
    Ok(json!({"enabled": true, "acquisitions": acquisitions}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn freeleech_cost() {
        assert_eq!(charged(1000, 100), 0);
        assert_eq!(charged(1000, 25), 750);
        assert_eq!(charged(1000, 0), 1000);
        assert_eq!(arr_discount(&json!(["Internal", "Halfleech"])), 50);
        assert_eq!(arr_discount(&json!("Freeleech, Internal")), 100);
        assert_eq!(arr_discount(&json!(["G_Freeleech75"])), 25);
        assert_eq!(arr_discount(&json!(["Freeleech25"])), 75);
        assert_eq!(arr_discount(&Value::Null), 0);
    }
    #[test]
    fn webhook_rejects_missing_hash() {
        assert!(acquisition("", "autobrr", 0, None).is_err());
    }
}
