use crate::{config::{Config, tracker_label}, db::Database, model::{AnalyticsState, Torrent}, util::{DAY_IN_SEC, now_unix}};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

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
    #[serde(default)]
    pub(crate) metadata: BTreeMap<String, Value>,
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
        "freeleech75" | "g_freeleech75" => 75,
        "halfleech" | "g_halfleech" => 50,
        "freeleech25" | "g_freeleech25" => 25,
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

mod distribution;
pub(crate) use distribution::{ReportFilter, report};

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
        assert_eq!(arr_discount(&json!(["G_Freeleech75"])), 75);
        assert_eq!(arr_discount(&json!(["Freeleech25"])), 25);
        assert_eq!(arr_discount(&Value::Null), 0);
    }
    #[test]
    fn webhook_preserves_arbitrary_release_metadata() {
        let payload = json!({
            "hash": "0123456789012345678901234567890123456789",
            "indexer": "Example",
            "size": 1234,
            "resolution": "1080p",
            "source": "WEB-DL",
            "codec": "H.265",
            "hdr": "",
            "media_type": "movie",
            "category": "Movies",
            "language": "English",
            "year": 2026,
            "seeders": 10,
            "leechers": 2,
            "freeleech": false,
            "freeleech_percent": 0,
            "metadata": {
                "container": "mkv",
                "audio": ["FLAC", "DTS"],
                "artists": "Example Artist",
                "has_cue": true
            }
        });
        let webhook: AutobrrWebhook = serde_json::from_value(payload).unwrap();
        let acquisition = from_autobrr(webhook).unwrap();
        assert_eq!(acquisition.release.unwrap().metadata["container"], "mkv");
    }

    #[test]
    fn old_webhooks_default_to_empty_metadata() {
        let payload = json!({
            "hash": "0123456789012345678901234567890123456789",
            "indexer": "Example",
            "size": 1234,
            "resolution": "1080p",
            "source": "WEB-DL",
            "codec": "H.265",
            "hdr": "",
            "media_type": "movie",
            "category": "Movies",
            "language": "English",
            "year": 2026,
            "seeders": null,
            "leechers": null,
            "freeleech": false,
            "freeleech_percent": 0
        });
        let webhook: AutobrrWebhook = serde_json::from_value(payload).unwrap();
        assert!(from_autobrr(webhook).unwrap().release.unwrap().metadata.is_empty());
    }

    #[test]
    fn webhook_rejects_missing_hash() {
        assert!(acquisition("", "autobrr", 0, None).is_err());
    }
}
