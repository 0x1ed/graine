use crate::{
    model::{
        ActivityEvent, AnalyticsPeriod, AnalyticsState, LeaderboardEntry, Torrent,
        TorrentAnalytics, TrackerAnalytics, TrackerHistoryPoint, TrackerHistoryTotals,
        TransferTotals,
    },
    util::{ANALYTICS_VERSION, DAY_IN_SEC, now_unix, period_starts},
};
use std::collections::{BTreeMap, HashMap, HashSet};

fn add_tracker_totals(
    trackers: &mut HashMap<String, TrackerAnalytics>,
    tracker: &str,
    is_cross_seed: bool,
    uploaded: u64,
    downloaded: u64,
) {
    let totals = trackers.entry(tracker.to_string()).or_default();
    totals.total.add(uploaded, downloaded);
    if is_cross_seed {
        totals.cross_seed.add(uploaded, downloaded);
    } else {
        totals.regular.add(uploaded, downloaded);
    }
}

fn counter_delta(current: u64, previous: u64) -> u64 {
    // qBittorrent can reset a counter when a torrent is rechecked/re-added. Count the new
    // counter value as fresh activity instead of allowing subtraction to underflow.
    current.checked_sub(previous).unwrap_or(current)
}

/// Update all-time counters and return observed deltas. Persistence is owned by the SQLite
/// layer so dry runs can calculate a preview without modifying stored state. All-time counters
/// are seeded from qBittorrent's lifetime counters on first observation. Period rankings begin
/// at installation; old lifetime traffic is not falsely attributed to the current week/month/year.
pub(crate) fn track_analytics(
    torrents: &[Torrent],
    mut state: AnalyticsState,
    acquisitions: &[crate::autobrr::Acquisition],
) -> (AnalyticsState, Vec<ActivityEvent>) {
    let now = now_unix();
    if state.tracking_started_at == 0 {
        state.tracking_started_at = now;
    }
    state.version = ANALYTICS_VERSION;
    let mut events = Vec::new();
    let captured: HashSet<_> = acquisitions.iter().filter_map(|a| Some((a.hash.as_str(), a.added_on?))).collect();

    for torrent in torrents {
        let tracker = crate::config::tracker_key(torrent);
        let is_cross_seed = torrent.is_cross();

        if let Some(previous) = state.torrents.get_mut(&torrent.hash) {
            let same_acquisition = previous.added_on == torrent.added_on;
            let previous_uploaded = if same_acquisition { previous.last_uploaded_counter } else { 0 };
            let previous_downloaded = if same_acquisition { previous.last_downloaded_counter } else { 0 };
            let uploaded_delta = counter_delta(torrent.uploaded, previous_uploaded);
            let downloaded_delta = counter_delta(torrent.downloaded, previous_downloaded);

            previous.is_private = torrent.is_private;
            previous.tracker_domains.clone_from(&torrent.tracker_domains);
            previous.name = torrent.name.clone();
            previous.tracker = tracker.clone();
            previous.category = torrent.category.clone();
            previous.added_on = torrent.added_on;
            previous.last_seen_at = now;
            previous.last_uploaded_counter = torrent.uploaded;
            previous.last_downloaded_counter = torrent.downloaded;
            previous.all_time_uploaded_bytes = previous
                .all_time_uploaded_bytes
                .saturating_add(uploaded_delta);
            previous.all_time_downloaded_bytes = previous
                .all_time_downloaded_bytes
                .saturating_add(downloaded_delta);

            add_tracker_totals(
                &mut state.trackers,
                &tracker,
                is_cross_seed,
                uploaded_delta,
                downloaded_delta,
            );

            if uploaded_delta > 0 || downloaded_delta > 0 {
                events.push(ActivityEvent {
                    event_id: format!(
                        "{}:{}:{}:{}:{}:{}",
                        torrent.hash, torrent.added_on,
                        previous_uploaded,
                        torrent.uploaded,
                        previous_downloaded,
                        torrent.downloaded
                    ),
                    timestamp: now,
                    added_on: torrent.added_on,
                    hash: torrent.hash.clone(),
                    name: torrent.name.clone(),
                    tracker,
                    category: torrent.category.clone(),
                    is_cross_seed,
                    uploaded_bytes: uploaded_delta,
                    downloaded_bytes: downloaded_delta,
                });
            }
        } else {
            let added_during_tracking =
                (torrent.added_on >= state.tracking_started_at && torrent.added_on <= now)
                || captured.contains(&(torrent.hash.as_str(), torrent.added_on));
            let period_uploaded = if added_during_tracking {
                torrent.uploaded
            } else {
                0
            };
            let period_downloaded = if added_during_tracking {
                torrent.downloaded
            } else {
                0
            };

            state.torrents.insert(
                torrent.hash.clone(),
                TorrentAnalytics {
                    name: torrent.name.clone(),
                    tracker: tracker.clone(),
                    category: torrent.category.clone(),
                    added_on: torrent.added_on,
                    first_seen_at: now,
                    last_seen_at: now,
                    all_time_uploaded_bytes: torrent.uploaded,
                    all_time_downloaded_bytes: torrent.downloaded,
                    last_uploaded_counter: torrent.uploaded,
                    last_downloaded_counter: torrent.downloaded,
                    is_private: torrent.is_private,
                    tracker_domains: torrent.tracker_domains.clone(),
                },
            );
            add_tracker_totals(
                &mut state.trackers,
                &tracker,
                is_cross_seed,
                torrent.uploaded,
                torrent.downloaded,
            );

            if period_uploaded > 0 || period_downloaded > 0 {
                events.push(ActivityEvent {
                    event_id: format!(
                        "{}:{}:0:{}:0:{}",
                        torrent.hash, torrent.added_on, torrent.uploaded, torrent.downloaded
                    ),
                    timestamp: now,
                    added_on: torrent.added_on,
                    hash: torrent.hash.clone(),
                    name: torrent.name.clone(),
                    tracker,
                    category: torrent.category.clone(),
                    is_cross_seed,
                    uploaded_bytes: period_uploaded,
                    downloaded_bytes: period_downloaded,
                });
            }
        }
    }



    (state, events)
}

fn event_identity(event: &ActivityEvent) -> String {
    if event.event_id.is_empty() {
        format!(
            "legacy:{}:{}:{}:{}",
            event.timestamp, event.hash, event.uploaded_bytes, event.downloaded_bytes
        )
    } else {
        event.event_id.clone()
    }
}

fn unique_events(events: &[ActivityEvent]) -> Vec<&ActivityEvent> {
    let mut seen = HashSet::new();
    events
        .iter()
        .filter(|event| seen.insert(event_identity(event)))
        .collect()
}

// A legacy host can be folded into Public only when every known association is public.
// Unknown or mixed associations retain their original attribution.
pub(crate) fn public_only_hosts(state: &AnalyticsState, events: &[ActivityEvent]) -> HashSet<String> {
    let mut public = HashSet::new();
    let mut other = HashSet::new();
    for torrent in state.torrents.values() {
        // Only the torrent's primary tracker identifies its tracker group.
        // Secondary announce URLs may be unrelated endpoints added to a private torrent.
        let host = crate::config::tracker_host(&torrent.tracker);
        let hosts = if crate::config::is_public(torrent.is_private, &torrent.tracker, &[]) {
            &mut public
        } else {
            &mut other
        };
        hosts.insert(host);
    }
    for event in events {
        let is_public = state.torrents.get(&event.hash)
            .map_or_else(|| crate::config::known_public_tracker(&event.tracker), |torrent| crate::config::is_public(torrent.is_private, &torrent.tracker, &[]));
        let host = crate::config::tracker_host(&event.tracker);
        let hosts = if is_public || host == "public" { &mut public } else { &mut other };
        hosts.insert(host);
    }
    public.retain(|host| !other.contains(host));
    public
}

fn all_time_baseline(
    state: &AnalyticsState,
    events: &[ActivityEvent],
    label: &impl Fn(&str) -> String,
) -> BTreeMap<String, TrackerHistoryTotals> {
    let mut observed = HashMap::<&str, TransferTotals>::new();
    for event in unique_events(events) {
        observed.entry(&event.hash).or_default().add(event.uploaded_bytes, event.downloaded_bytes);
    }
    let mut baseline = BTreeMap::<String, TrackerHistoryTotals>::new();
    for (hash, torrent) in &state.torrents {
        let totals = observed.get(hash.as_str()).cloned().unwrap_or_default();
        let tracker = label(if crate::config::is_public(torrent.is_private, &torrent.tracker, &torrent.tracker_domains) { "public" } else { &torrent.tracker });
        baseline.entry(tracker).or_default().add(
            torrent.all_time_uploaded_bytes.saturating_sub(totals.uploaded_bytes),
            torrent.all_time_downloaded_bytes.saturating_sub(totals.downloaded_bytes),
            torrent.category.ends_with(".cross"),
        );
    }
    baseline
}

type Discounts<'a> = HashMap<(&'a str, u64), u8>;

fn charged_event(event: &ActivityEvent, discounts: &Discounts<'_>) -> u64 {
    let discount = if event.added_on == 0 || event.is_cross_seed { 0 } else {
        discounts.get(&(event.hash.as_str(), event.added_on)).copied().unwrap_or(0)
    };
    crate::autobrr::charged(event.downloaded_bytes, discount)
}

fn tracker_history(
    start: u64,
    now: u64,
    baseline: BTreeMap<String, TrackerHistoryTotals>,
    events: &[ActivityEvent],
    label: &impl Fn(&str) -> String,
    discounts: &Discounts<'_>,
) -> Vec<TrackerHistoryPoint> {
    // One point per day keeps the graph readable without losing the observed transfer totals.
    let mut daily: BTreeMap<u64, BTreeMap<String, TrackerHistoryTotals>> = BTreeMap::new();
    for event in unique_events(events) {
        if event.timestamp < start
            || event.timestamp > now
        {
            continue;
        }

        let day = (event.timestamp / DAY_IN_SEC) * DAY_IN_SEC;
        // Place the daily aggregate at the end of its day (or now for the current day),
        // so the initial point remains the period baseline rather than including same-day traffic.
        let timestamp = day.saturating_add(DAY_IN_SEC).min(now).max(start);
        daily
            .entry(timestamp)
            .or_default()
            .entry(label(&event.tracker))
            .or_default()
            .add(
                event.uploaded_bytes,
                charged_event(event, discounts),
                event.is_cross_seed,
            );
    }

    let mut cumulative = baseline;
    let mut points = vec![TrackerHistoryPoint {
        timestamp: start,
        trackers: cumulative.clone(),
    }];

    for (timestamp, deltas) in daily {
        for (tracker, delta) in deltas {
            let totals = cumulative.entry(tracker).or_default();
            totals.total_net_bytes += delta.total_net_bytes;
            totals.regular_net_bytes += delta.regular_net_bytes;
            totals.cross_seed_net_bytes += delta.cross_seed_net_bytes;
        }

        if timestamp <= start {
            points[0].trackers = cumulative.clone();
        } else {
            points.push(TrackerHistoryPoint {
                timestamp,
                trackers: cumulative.clone(),
            });
        }
    }

    if now > points.last().map_or(start, |point| point.timestamp) {
        points.push(TrackerHistoryPoint {
            timestamp: now,
            trackers: cumulative,
        });
    }

    points
}

fn all_time_period(
    state: &AnalyticsState,
    events: &[ActivityEvent],
    now: u64,
    label: &impl Fn(&str) -> String,
    discounts: &Discounts<'_>,
    classified: &[ActivityEvent],
) -> AnalyticsPeriod {
    let mut savings: HashMap<&str, u64> = HashMap::new();
    for event in unique_events(events) {
        *savings.entry(event.hash.as_str()).or_default() += event.downloaded_bytes - charged_event(event, discounts);
    }
    let torrents = state
        .torrents
        .iter()
        .map(|(hash, torrent)| LeaderboardEntry {
            hash: hash.clone(),
            name: torrent.name.clone(),
            tracker: label(if crate::config::is_public(torrent.is_private, &torrent.tracker, &torrent.tracker_domains) { "public" } else { &torrent.tracker }),
            category: torrent.category.clone(),
            is_cross_seed: torrent.category.ends_with(".cross"),
            is_deleted: false,
            added_on: torrent.added_on,
            uploaded_bytes: torrent.all_time_uploaded_bytes,
            downloaded_bytes: torrent.all_time_downloaded_bytes,
            net_bytes: i128::from(torrent.all_time_uploaded_bytes) - i128::from(torrent.all_time_downloaded_bytes.saturating_sub(savings.get(hash.as_str()).copied().unwrap_or(0))),
            timestamp: torrent.last_seen_at,
        })
        .collect();

    let start = if state.tracking_started_at == 0 {
        now
    } else {
        state.tracking_started_at
    };
    let baseline = all_time_baseline(state, events, label);

    AnalyticsPeriod {
        torrents,
        tracker_history: tracker_history(start, now, baseline, classified, label, discounts),
    }
}

fn activity_period(
    events: &[ActivityEvent],
    start: u64,
    now: u64,
    label: &impl Fn(&str) -> String,
    discounts: &Discounts<'_>,
) -> AnalyticsPeriod {
    let mut torrents: HashMap<String, LeaderboardEntry> = HashMap::new();

    for event in unique_events(events) {
        if event.timestamp < start
            || event.timestamp > now
        {
            continue;
        }

        let torrent = torrents
            .entry(event.hash.clone())
            .or_insert_with(|| LeaderboardEntry {
                hash: event.hash.clone(),
                name: event.name.clone(),
                tracker: label(&event.tracker),
                category: event.category.clone(),
                is_cross_seed: event.is_cross_seed,
                is_deleted: false,
                added_on: event.added_on,
                uploaded_bytes: 0,
                downloaded_bytes: 0,
                net_bytes: 0,
                timestamp: event.timestamp,
            });
        torrent.name = event.name.clone();
        torrent.tracker = label(&event.tracker);
        torrent.category = event.category.clone();
        torrent.is_cross_seed = event.is_cross_seed;
        torrent.uploaded_bytes = torrent.uploaded_bytes.saturating_add(event.uploaded_bytes);
        torrent.downloaded_bytes = torrent
            .downloaded_bytes
            .saturating_add(event.downloaded_bytes);
        torrent.net_bytes += i128::from(event.uploaded_bytes) - i128::from(charged_event(event, discounts));
        torrent.timestamp = torrent.timestamp.max(event.timestamp);
    }

    AnalyticsPeriod {
        torrents: torrents.into_values().collect(),
        tracker_history: tracker_history(start, now, BTreeMap::new(), events, label, discounts),
    }
}

fn classified_events(state: &AnalyticsState, events: &[ActivityEvent]) -> Vec<ActivityEvent> {
    events.iter().cloned().map(|mut event| {
        if let Some(torrent) = state.torrents.get(&event.hash) {
            if crate::config::is_public(torrent.is_private, &torrent.tracker, &torrent.tracker_domains) {
                event.tracker = "public".into();
            } else if event.added_on == 0 || event.added_on == torrent.added_on {
                event.tracker.clone_from(&torrent.tracker);
            }
        } else if crate::config::known_public_tracker(&event.tracker) {
            event.tracker = "public".into();
        }
        event
    }).collect()
}

pub(crate) fn build_periods(
    state: &AnalyticsState,
    stored_events: &[ActivityEvent],
    current_events: &[ActivityEvent],
    acquisitions: &[crate::autobrr::Acquisition],
    now: u64,
    label: &impl Fn(&str) -> String,
) -> HashMap<String, AnalyticsPeriod> {
    let mut events = stored_events.to_vec();
    // In --dry mode current deltas are not persisted, but should appear in the preview.
    events.extend_from_slice(current_events);
    let discounts: Discounts<'_> = acquisitions.iter().filter_map(|a| Some(((a.hash.as_str(), a.added_on?), a.discount))).collect();
    let (week, month, year) = period_starts(now);
    let classified = classified_events(state, &events);

    HashMap::from([
        ("all".to_string(), all_time_period(state, &events, now, label, &discounts, &classified)),
        ("year".to_string(), activity_period(&classified, year, now, label, &discounts)),
        (
            "month".to_string(),
            activity_period(&classified, month, now, label, &discounts),
        ),
        ("week".to_string(), activity_period(&classified, week, now, label, &discounts)),
    ])
}


#[cfg(test)]
mod public_tracker_tests {
    use super::*;
    use crate::config::{Config, tracker_label};

    #[test]
    fn secondary_announce_urls_do_not_make_public_tracker_hosts_mixed() {
        let mut state = AnalyticsState::default();
        state.torrents.insert("private".into(), serde_json::from_value(serde_json::json!({
            "name": "private torrent",
            "tracker": "tracker.yggreborn.org",
            "category": "radarr",
            "added_on": 1,
            "first_seen_at": 1,
            "last_seen_at": 1,
            "all_time_uploaded_bytes": 0,
            "all_time_downloaded_bytes": 0,
            "last_uploaded_counter": 0,
            "last_downloaded_counter": 0,
            "is_private": true,
            "tracker_domains": ["tracker.yggreborn.org", "tracker.shared-public.example", "103.251.166.126"]
        })).unwrap());
        state.torrents.insert("public".into(), serde_json::from_value(serde_json::json!({
            "name": "public torrent",
            "tracker": "tracker.shared-public.example",
            "category": "radarr",
            "added_on": 1,
            "first_seen_at": 1,
            "last_seen_at": 1,
            "all_time_uploaded_bytes": 0,
            "all_time_downloaded_bytes": 0,
            "last_uploaded_counter": 0,
            "last_downloaded_counter": 0,
            "is_private": false,
            "tracker_domains": ["tracker.shared-public.example"]
        })).unwrap());

        let public = public_only_hosts(&state, &[]);
        assert!(public.contains("tracker.shared-public.example"));
        assert!(!public.contains("tracker.yggreborn.org"));
        assert!(!public.contains("103.251.166.126"));
    }

    #[test]
    fn known_public_history_is_grouped_without_changing_totals() {
        let cfg: Config = toml::from_str(r#"
            qbittorrent.address = "http://localhost:8080"
            disk_path = "/data"
            managed_categories = ["radarr"]
        "#).unwrap();
        let now = 1_700_000_000;
        let mut state = AnalyticsState { tracking_started_at: now - DAY_IN_SEC, ..Default::default() };
        state.torrents.insert("hash".into(), serde_json::from_value(serde_json::json!({
            "name": "torrent", "tracker": "public", "category": "radarr",
            "added_on": 1, "first_seen_at": 1, "last_seen_at": now,
            "all_time_uploaded_bytes": 100, "all_time_downloaded_bytes": 20,
            "last_uploaded_counter": 100, "last_downloaded_counter": 20,
            "is_private": false, "tracker_domains": ["public.example.org"]
        })).unwrap());
        add_tracker_totals(&mut state.trackers, "public.example.org", false, 100, 20);
        let event = ActivityEvent {
            event_id: "old".into(), added_on: 0, timestamp: now - 60,
            hash: "hash".into(), name: "torrent".into(), tracker: "public.example.org".into(),
            category: "radarr".into(), is_cross_seed: false, uploaded_bytes: 40, downloaded_bytes: 10,
        };
        let periods = build_periods(&state, &[event], &[], &[], now, &|host| tracker_label(&cfg, host));
        let totals = &periods["all"].tracker_history.last().unwrap().trackers;
        assert_eq!(totals.len(), 1);
        assert_eq!(totals["Public"].total_net_bytes, 80);
        assert_eq!(periods["all"].torrents[0].tracker, "Public");
    }

    #[test]
    fn regrouping_does_not_change_raw_counters() {
        let mut cfg: Config = toml::from_str(r#"
            qbittorrent.address = "http://localhost:8080"
            disk_path = "/data"
            managed_categories = ["radarr"]
        "#).unwrap();
        let now = 1_700_000_000;
        let mut state = AnalyticsState { tracking_started_at: now - DAY_IN_SEC, ..Default::default() };
        for (hash, host, private) in [("a", "one.example.org", true), ("b", "two.example.net", true), ("c", "public.example.org", false)] {
            state.torrents.insert(hash.into(), serde_json::from_value(serde_json::json!({
                "name": hash, "tracker": host, "category": "radarr", "added_on": 1,
                "first_seen_at": 1, "last_seen_at": now, "all_time_uploaded_bytes": 100,
                "all_time_downloaded_bytes": 20, "last_uploaded_counter": 100,
                "last_downloaded_counter": 20, "is_private": private, "tracker_domains": [host]
            })).unwrap());
        }
        let before = serde_json::to_value(&state).unwrap();
        let periods = build_periods(&state, &[], &[], &[], now, &|host| tracker_label(&cfg, host));
        assert_eq!(periods["all"].tracker_history.last().unwrap().trackers.len(), 3);
        cfg.tracker_aliases.insert("one.example.org".into(), "Merged".into());
        cfg.tracker_aliases.insert("two.example.net".into(), "Merged".into());
        let periods = build_periods(&state, &[], &[], &[], now, &|host| tracker_label(&cfg, host));
        let totals = &periods["all"].tracker_history.last().unwrap().trackers;
        assert_eq!(totals.len(), 2);
        assert_eq!(totals["Merged"].total_net_bytes, 160);
        assert_eq!(totals["Public"].total_net_bytes, 80);
        assert_eq!(serde_json::to_value(&state).unwrap(), before);
        cfg.tracker_aliases.clear();
        let periods = build_periods(&state, &[], &[], &[], now, &|host| tracker_label(&cfg, host));
        assert_eq!(periods["all"].tracker_history.last().unwrap().trackers.len(), 3);
    }

}
