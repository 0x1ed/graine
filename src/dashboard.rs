use crate::{
    config::tracker_key,
    model::{Cluster, DashboardCluster, DashboardMember, DeletionBatch, DeletionEvent, HistorySnapshot},
};
use std::collections::HashSet;

pub(crate) fn cluster_dashboard_row(
    tag: &str,
    cluster: &Cluster,
    is_dry: bool,
) -> DashboardCluster {
    let mut torrent_names: Vec<String> = cluster
        .torrents
        .iter()
        .map(|torrent| torrent.name.clone())
        .collect();
    torrent_names.sort();

    let name = cluster
        .torrents
        .iter()
        .min_by_key(|torrent| torrent.added_on)
        .map(|torrent| torrent.name.clone())
        .unwrap_or_else(|| "Unknown cluster".to_string());

    let mut tracker_hosts: Vec<String> = cluster
        .torrents
        .iter()
        .map(|torrent| tracker_key(torrent))
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    tracker_hosts.sort();

    let (status, reason) = match tag {
        "(DEL-DISK)" => (
            (if is_dry { "WOULD DELETE" } else { "DELETED" }).to_string(),
            Some("Disk watermark".to_string()),
        ),
        "(FREE)" => ("FREE".to_string(), None),
        "(GRACE)" => ("GRACE".to_string(), None),
        _ => ("GOOD".to_string(), None),
    };

    let mut members: Vec<DashboardMember> = cluster.torrents.iter().map(|torrent| DashboardMember {
        hash: torrent.hash.clone(),
        name: torrent.name.clone(),
        tracker: tracker_key(torrent),
        category: crate::config::base_category(&torrent.category).to_string(),
        is_cross_seed: torrent.is_cross(),
        uploaded_bytes: torrent.uploaded,
        seeding_days: torrent.seeding_time as f64 / crate::util::DAY_IN_SEC as f64,
        inactive_days: crate::util::now_unix().saturating_sub(torrent.last_activity) as f64
            / crate::util::DAY_IN_SEC as f64,
        adjusted_upload_per_day: crate::storage::adjusted_upload_per_day(
            torrent,
            crate::util::now_unix(),
        ),
    }).collect();
    members.sort_by(|a, b| a.is_cross_seed.cmp(&b.is_cross_seed).then_with(|| a.name.cmp(&b.name)));

    DashboardCluster {
        rank: cluster.rank,
        name,
        torrent_names,
        tracker_hosts,
        category: cluster.category.clone(),
        status,
        reason,
        score: cluster.score.is_finite().then_some(cluster.score),
        cost_bytes: cluster.cost,
        data_bytes: cluster.data_bytes,
        uploaded_bytes: cluster.uploaded,
        seeding_days: cluster.days as f64,
        torrent_count: cluster.torrents.len(),
        cross_seed_count: cluster
            .torrents
            .iter()
            .filter(|torrent| torrent.is_cross())
            .count(),
        grace_remaining_seconds: cluster.grace_remaining_seconds,
        members,
    }
}

pub(crate) fn deletion_batch(
    dropped: &[Cluster],
    timestamp: u64,
    observed_reclaimed_bytes: Option<u64>,
) -> DeletionBatch {
    let clusters = dropped
        .iter()
        .map(|cluster| {
            let mut torrent_names: Vec<String> = cluster
                .torrents
                .iter()
                .map(|torrent| torrent.name.clone())
                .collect();
            torrent_names.sort();

            let mut tracker_hosts: Vec<String> = cluster
                .torrents
                .iter()
                .map(|torrent| tracker_key(torrent))
                .collect::<HashSet<_>>()
                .into_iter()
                .collect();
            tracker_hosts.sort();

            DeletionEvent {
                cross_seed_count: Some(cluster.torrents.iter().filter(|torrent| torrent.is_cross()).count()),
                name: cluster
                    .torrents
                    .iter()
                    .min_by_key(|torrent| torrent.added_on)
                    .map(|torrent| torrent.name.clone())
                    .unwrap_or_else(|| "Unknown cluster".to_string()),
                torrent_names,
                torrent_hashes: cluster.torrents.iter().map(|t| t.hash.clone()).collect(),
                tracker_hosts,
                category: cluster.category.clone(),
                reason: "Disk watermark".to_string(),
                score: cluster.score.is_finite().then_some(cluster.score),
                estimated_reclaimed_bytes: cluster.cost,
                uploaded_bytes: cluster.uploaded,
                seeding_days: cluster.days as f64,
            }
        })
        .collect();

    let estimated_reclaimed_bytes = dropped
        .iter()
        .map(|cluster| cluster.cost)
        .fold(0_u64, u64::saturating_add);

    DeletionBatch {
        batch_id: timestamp.to_string(),
        timestamp,
        estimated_reclaimed_bytes,
        observed_reclaimed_bytes,
        clusters,
    }
}

pub(crate) struct SnapshotInput {
    pub(crate) timestamp: u64,
    pub(crate) disk_used: u64,
    pub(crate) disk_total: u64,
    pub(crate) projected_used: u64,
    pub(crate) estimated_reclaimed: u64,
    pub(crate) actual_reclaimed: Option<u64>,
    pub(crate) reclaimable_bytes: u64,
    pub(crate) protected_bytes: u64,
    pub(crate) category_usage: std::collections::BTreeMap<String, u64>,
    pub(crate) high_watermark: f64,
    pub(crate) low_watermark: f64,
}

pub(crate) fn history_snapshot(input: SnapshotInput) -> HistorySnapshot {
    let SnapshotInput {
        timestamp,
        disk_used,
        disk_total,
        projected_used,
        estimated_reclaimed,
        actual_reclaimed,
        reclaimable_bytes,
        protected_bytes,
        category_usage,
        high_watermark,
        low_watermark,
    } = input;
    HistorySnapshot {
        timestamp,
        disk_used_bytes: disk_used,
        disk_total_bytes: disk_total,
        disk_used_percent: if disk_total == 0 {
            0.0
        } else {
            disk_used as f64 / disk_total as f64 * 100.0
        },
        projected_used_bytes: projected_used,
        projected_used_percent: if disk_total == 0 {
            0.0
        } else {
            projected_used as f64 / disk_total as f64 * 100.0
        },
        high_watermark_percent: high_watermark * 100.0,
        low_watermark_percent: low_watermark * 100.0,
        reclaimable_bytes,
        protected_bytes,
        estimated_reclaimed_bytes: estimated_reclaimed,
        actual_reclaimed_bytes: actual_reclaimed,
        category_usage,
    }
}

// Keep hosts once per hash across ranking and all leaderboard periods.
pub(crate) fn torrent_hosts(
    state: &crate::model::AnalyticsState,
) -> std::collections::HashMap<String, Vec<String>> {
    state
        .torrents
        .iter()
        .filter_map(|(hash, torrent)| {
            let mut hosts: Vec<_> = torrent
                .tracker_domains
                .iter()
                .chain(std::iter::once(&torrent.tracker))
                .map(|value| crate::config::tracker_host(value))
                .filter(|host| !matches!(host.as_str(), "public" | "unknown"))
                .collect();
            hosts.sort_unstable();
            hosts.dedup();
            (!hosts.is_empty()).then(|| (hash.clone(), hosts))
        })
        .collect()
}

pub(crate) struct TrackerDisplay<'a> {
    pub(crate) config: &'a crate::config::Config,
    pub(crate) analytics: &'a crate::model::AnalyticsState,
    pub(crate) public_hosts: &'a HashSet<String>,
}

impl TrackerDisplay<'_> {
    fn torrent_label(&self, torrent: &crate::model::TorrentAnalytics) -> String {
        if crate::config::is_public(torrent.is_private, &torrent.tracker, &torrent.tracker_domains) { "Public".into() } else {
            crate::config::tracker_label(self.config, &torrent.tracker)
        }
    }

    fn label(&self, raw: &str) -> String {
        if self.public_hosts.contains(&crate::config::tracker_host(raw)) { return "Public".into(); }
        let host = crate::config::tracker_host(raw);
        if host == "public" { return "Public".into(); }
        let mut labels: Vec<_> = self.analytics.torrents.values().filter(|t| {
            t.tracker == host || t.tracker_domains.contains(&host)
                || crate::config::tracker_group(self.config, &t.tracker).is_some_and(|group| group.name.eq_ignore_ascii_case(raw))
        }).map(|t| self.torrent_label(t)).collect();
        labels.sort(); labels.dedup();
        if labels.len() == 1 { return labels.remove(0); }
        if labels.is_empty() && crate::config::known_public_tracker(raw) { return "Public".into(); }
        if !raw.contains('.') && !raw.contains("://") { return raw.to_owned(); }
        crate::config::tracker_label(self.config, raw)
    }

    fn member_label(&self, hash: Option<&str>, name: &str, raw: &str) -> String {
        if let Some(torrent) = hash.and_then(|h| self.analytics.torrents.get(h)) {
            return self.torrent_label(torrent);
        }
        let mut labels: Vec<_> = self.analytics.torrents.values().filter(|t| t.name == name)
            .map(|t| self.torrent_label(t)).collect();
        labels.sort(); labels.dedup();
        if labels.len() == 1 { return labels.remove(0); }
        self.label(raw)
    }

    pub(crate) fn deletion(&self, batch: &mut DeletionBatch) {
        for cluster in &mut batch.clusters {
            let mut labels: Vec<_> = if !cluster.torrent_hashes.is_empty() && cluster.torrent_hashes.iter().all(|h| self.analytics.torrents.contains_key(h)) {
                cluster.torrent_hashes.iter().filter_map(|h| self.analytics.torrents.get(h)).map(|t| self.torrent_label(t)).collect()
            } else {
                let names: HashSet<_> = cluster.torrent_names.iter().map(String::as_str).collect();
                let matches: Vec<_> = self.analytics.torrents.values().filter(|torrent| names.contains(torrent.name.as_str())).collect();
                if matches.len() == cluster.torrent_names.len() && !matches.is_empty()
                    && names.iter().all(|name| matches.iter().any(|torrent| torrent.name.as_str() == *name)) {
                    matches.iter().map(|torrent| self.torrent_label(torrent)).collect()
                } else {
                    cluster.tracker_hosts.iter().map(|host| self.label(host)).collect()
                }
            };
            labels.sort(); labels.dedup(); cluster.tracker_hosts = labels;
        }
    }

    pub(crate) fn periods(&self, payload: &mut serde_json::Value) {
        if let Some(periods) = payload.get_mut("periods").and_then(|v| v.as_object_mut()) {
            for period in periods.values_mut() {
                if let Some(torrents) = period.get_mut("torrents").and_then(|v| v.as_array_mut()) {
                    for torrent in torrents {
                        let label = self.member_label(torrent["hash"].as_str(), torrent["name"].as_str().unwrap_or_default(), torrent["tracker"].as_str().unwrap_or_default());
                        torrent["tracker"] = serde_json::json!(label);
                    }
                }
                if let Some(points) = period.get_mut("tracker_history").and_then(|v| v.as_array_mut()) {
                    for point in points {
                        let Some(trackers) = point["trackers"].as_object() else { continue; };
                        let mut grouped = std::collections::BTreeMap::<String, crate::model::TrackerHistoryTotals>::new();
                        for (host, totals) in trackers {
                            let label = self.label(host);
                            let entry = grouped.entry(label).or_default();
                            entry.total_net_bytes += i128::from(totals["total_net_bytes"].as_i64().unwrap_or_default());
                            entry.regular_net_bytes += i128::from(totals["regular_net_bytes"].as_i64().unwrap_or_default());
                            entry.cross_seed_net_bytes += i128::from(totals["cross_seed_net_bytes"].as_i64().unwrap_or_default());
                        }
                        point["trackers"] = serde_json::json!(grouped);
                    }
                }
            }
        }
    }

    pub(crate) fn ranking(&self, payload: &mut serde_json::Value) {
        if let Some(rows) = payload.get_mut("ranking").and_then(|v| v.as_array_mut()) {
            for row in rows {
                let mut labels = Vec::new();
                if let Some(members) = row.get_mut("members").and_then(|v| v.as_array_mut()) {
                    for member in members {
                        let label = self.member_label(member.get("hash").and_then(|v| v.as_str()), member["name"].as_str().unwrap_or_default(), member["tracker"].as_str().unwrap_or_default());
                        member["tracker"] = serde_json::json!(label);
                        labels.push(label);
                    }
                }
                if labels.is_empty() {
                    if let Some(hosts) = row["tracker_hosts"].as_array() {
                        labels.extend(hosts.iter().filter_map(|v| v.as_str()).map(|host| self.label(host)));
                    }
                }
                labels.sort(); labels.dedup(); row["tracker_hosts"] = serde_json::json!(labels);
            }
        }
        if let Some(batches) = payload.get_mut("deletions").and_then(|v| v.as_array_mut()) {
            for batch in batches {
                if let Ok(mut parsed) = serde_json::from_value::<DeletionBatch>(batch.clone()) {
                    self.deletion(&mut parsed); *batch = serde_json::json!(parsed);
                }
            }
        }
    }
}

#[test]
fn public_tracker_details_are_scoped_to_each_hash() {
    let mut state = crate::model::AnalyticsState::default();
    for hash in ["a", "b"] {
        let host = format!("{hash}.example.org");
        let torrent = serde_json::from_value(serde_json::json!({
            "name": "same name", "tracker": "public", "category": "radarr",
            "added_on": 1, "first_seen_at": 1, "last_seen_at": 1,
            "all_time_uploaded_bytes": 0, "all_time_downloaded_bytes": 0,
            "last_uploaded_counter": 0, "last_downloaded_counter": 0,
            "is_private": false,
            "tracker_domains": [host, format!("https://{host}/announce?key=private"), "unknown"]
        }))
        .unwrap();
        state.torrents.insert(hash.into(), torrent);
    }
    let hosts = torrent_hosts(&state);
    assert_eq!(hosts["a"], ["a.example.org"]);
    assert_eq!(hosts["b"], ["b.example.org"]);
}
