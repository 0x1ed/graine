use crate::{
    config::tracker_key,
    model::{Cluster, DashboardCluster, DashboardMember, DeletionBatch, DeletionEvent, HistorySnapshot},
};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub(crate) fn add_freeleech_metadata(
    payload: &mut serde_json::Value,
    acquisitions: &[crate::autobrr::Acquisition],
) {
    let discounts: HashMap<(&str, u64), u8> = acquisitions
        .iter()
        .filter_map(|record| {
            record
                .added_on
                .map(|added_on| ((record.hash.as_str(), added_on), record.discount))
        })
        .collect();

    let Some(rows) = payload
        .get_mut("ranking")
        .and_then(serde_json::Value::as_array_mut)
    else {
        return;
    };

    for row in rows {
        let Some(members) = row
            .get_mut("members")
            .and_then(serde_json::Value::as_array_mut)
        else {
            continue;
        };

        for member in members {
            let Some(hash) = member.get("hash").and_then(serde_json::Value::as_str) else {
                continue;
            };
            let Some(added_on) = member.get("added_on").and_then(serde_json::Value::as_u64) else {
                continue;
            };

            if let Some(percent) = discounts.get(&(hash, added_on)) {
                member["freeleech_percent"] = serde_json::json!(percent);
            }
        }
    }
}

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

    let main_torrent = cluster
        .torrents
        .iter()
        .filter(|torrent| !torrent.is_cross())
        .min_by_key(|torrent| torrent.added_on)
        .or_else(|| {
            cluster
                .torrents
                .iter()
                .min_by_key(|torrent| torrent.added_on)
        });
    let name = main_torrent
        .map(|torrent| torrent.name.clone())
        .unwrap_or_else(|| "Unknown cluster".to_string());

    let mut tracker_hosts: Vec<String> = cluster
        .torrents
        .iter()
        .map(tracker_key)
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
        added_on: torrent.added_on,
        last_activity: torrent.last_activity,
        tracker: tracker_key(torrent),
        category: crate::config::base_category(&torrent.category).to_string(),
        is_cross_seed: torrent.is_cross(),
        uploaded_bytes: torrent.uploaded,
        seeding_days: torrent.seeding_time as f64 / crate::util::DAY_IN_SEC as f64,
        inactive_days: crate::util::now_unix().saturating_sub(torrent.last_activity) as f64
            / crate::util::DAY_IN_SEC as f64,
        inactivity_weighted_upload_bytes: crate::storage::inactivity_weighted_upload_bytes(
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
    acquisitions: &[crate::autobrr::Acquisition],
) -> DeletionBatch {
    let discounts: HashMap<(String, u64), u8> = acquisitions
        .iter()
        .filter_map(|record| {
            record.added_on.map(|added_on| {
                ((record.hash.to_ascii_lowercase(), added_on), record.discount)
            })
        })
        .collect();
    let clusters = dropped
        .iter()
        .map(|cluster| {
            let net_bytes = cluster.torrents.iter().fold(0_i128, |total, torrent| {
                let discount = if torrent.is_cross() {
                    0
                } else {
                    discounts
                        .get(&(torrent.hash.to_ascii_lowercase(), torrent.added_on))
                        .copied()
                        .unwrap_or(0)
                };
                total + i128::from(torrent.uploaded)
                    - i128::from(crate::autobrr::charged(torrent.downloaded, discount))
            });
            let mut torrent_names: Vec<String> = cluster
                .torrents
                .iter()
                .map(|torrent| torrent.name.clone())
                .collect();
            torrent_names.sort();

            let mut tracker_hosts: Vec<String> = cluster
                .torrents
                .iter()
                .map(tracker_key)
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
                net_bytes: Some(net_bytes),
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

fn find_tracker_root(parents: &mut HashMap<String, String>, domain: &str) -> String {
    let parent = parents.get(domain).cloned().unwrap_or_else(|| domain.to_owned());
    if parent == domain {
        return domain.to_owned();
    }
    let root = find_tracker_root(parents, &parent);
    parents.insert(domain.to_owned(), root.clone());
    root
}

fn union_tracker_domains(
    parents: &mut HashMap<String, String>,
    left: &str,
    right: &str,
) {
    let left_root = find_tracker_root(parents, left);
    let right_root = find_tracker_root(parents, right);
    if left_root == right_root {
        return;
    }
    if left_root < right_root {
        parents.insert(right_root, left_root);
    } else {
        parents.insert(left_root, right_root);
    }
}

fn configured_tracker_label(config: &crate::config::Config, raw: &str) -> Option<String> {
    let host = crate::config::tracker_host(raw);
    let domain = crate::config::tracker_domain(&host);
    config
        .tracker_aliases
        .get(&host)
        .or_else(|| config.tracker_aliases.get(&domain))
        .cloned()
        .or_else(|| {
            crate::config::tracker_group(config, &host)
                .or_else(|| crate::config::tracker_group(config, &domain))
                .map(|group| group.name.clone())
        })
}

pub(crate) struct TrackerDisplay<'a> {
    pub(crate) config: &'a crate::config::Config,
    pub(crate) analytics: &'a crate::model::AnalyticsState,
    pub(crate) public_hosts: &'a HashSet<String>,
    labels: HashMap<String, String>,
}

impl<'a> TrackerDisplay<'a> {
    pub(crate) fn new(
        config: &'a crate::config::Config,
        analytics: &'a crate::model::AnalyticsState,
        public_hosts: &'a HashSet<String>,
    ) -> Self {
        let mut parents = HashMap::<String, String>::new();
        let mut source_hosts = HashMap::<String, BTreeSet<String>>::new();
        let private_torrents: Vec<_> = analytics
            .torrents
            .values()
            .filter(|torrent| {
                !crate::config::is_public(torrent.is_private, &torrent.tracker, &[])
            })
            .collect();
        let primary_domains: BTreeSet<_> = private_torrents
            .iter()
            .map(|torrent| crate::config::tracker_domain(&torrent.tracker))
            .filter(|domain| {
                !matches!(domain.as_str(), "public" | "unknown")
                    && domain.parse::<std::net::IpAddr>().is_err()
            })
            .collect();
        let mut pair_occurrences = HashMap::<(String, String), usize>::new();

        for torrent in &private_torrents {
            // Secondary announce URLs are not tracker identities on their own.
            // Only associate domains that also occur as primary trackers.
            let hosts: BTreeSet<_> = torrent
                .tracker_domains
                .iter()
                .chain(std::iter::once(&torrent.tracker))
                .map(|raw| crate::config::tracker_host(raw))
                .filter(|host| {
                    !matches!(host.as_str(), "public" | "unknown")
                        && host.parse::<std::net::IpAddr>().is_err()
                        && primary_domains.contains(&crate::config::tracker_domain(host))
                })
                .collect();
            let domains: BTreeSet<_> = hosts
                .iter()
                .map(|host| crate::config::tracker_domain(host))
                .collect();

            for host in hosts {
                source_hosts
                    .entry(crate::config::tracker_domain(&host))
                    .or_default()
                    .insert(host);
            }
            for domain in &domains {
                parents.entry(domain.clone()).or_insert_with(|| domain.clone());
            }

            let domains: Vec<_> = domains.into_iter().collect();
            for (index, left) in domains.iter().enumerate() {
                for right in domains.iter().skip(index + 1) {
                    *pair_occurrences
                        .entry((left.clone(), right.clone()))
                        .or_default() += 1;
                }
            }
        }

        for ((left, right), occurrences) in pair_occurrences {
            // Require independent torrents before treating shared domains as one tracker.
            if occurrences >= 2 {
                union_tracker_domains(&mut parents, &left, &right);
            }
        }

        let domains: Vec<_> = parents.keys().cloned().collect();
        let mut components =
            BTreeMap::<String, (BTreeSet<String>, BTreeSet<String>)>::new();
        for domain in domains {
            let root = find_tracker_root(&mut parents, &domain);
            let component = components.entry(root).or_default();
            component.0.insert(domain.clone());
            if let Some(hosts) = source_hosts.get(&domain) {
                component.1.extend(hosts.iter().cloned());
            }
        }

        let mut labels = HashMap::new();
        for (_, (domains, hosts)) in components {
            let label = hosts
                .iter()
                .find_map(|host| configured_tracker_label(config, host))
                .or_else(|| domains.first().cloned())
                .unwrap_or_default();
            for domain in domains {
                labels.insert(domain, label.clone());
            }
        }

        Self {
            config,
            analytics,
            public_hosts,
            labels,
        }
    }

    pub(crate) fn torrent_label(&self, torrent: &crate::model::TorrentAnalytics) -> String {
        if crate::config::is_public(
            torrent.is_private,
            &torrent.tracker,
            &torrent.tracker_domains,
        ) {
            "Public".into()
        } else {
            self.label(&torrent.tracker)
        }
    }

    pub(crate) fn label(&self, raw: &str) -> String {
        let host = crate::config::tracker_host(raw);
        if host == "public" || self.public_hosts.contains(&host) {
            return "Public".into();
        }
        let domain = crate::config::tracker_domain(&host);
        if self.public_hosts.contains(&domain) {
            return "Public".into();
        }
        if crate::config::known_public_tracker(&host) {
            return "Public".into();
        }
        if let Some(label) = self.labels.get(&domain) {
            return label.clone();
        }
        if !raw.contains('.') && !raw.contains("://") {
            return raw.to_owned();
        }
        crate::config::tracker_label(self.config, raw)
    }

    fn member_label(&self, hash: Option<&str>, name: &str, raw: &str) -> String {
        if let Some(torrent) = hash.and_then(|h| self.analytics.torrents.get(h)) {
            return self.torrent_label(torrent);
        }
        let mut labels: Vec<_> = self
            .analytics
            .torrents
            .values()
            .filter(|torrent| torrent.name == name)
            .map(|torrent| self.torrent_label(torrent))
            .collect();
        labels.sort();
        labels.dedup();
        if labels.len() == 1 {
            return labels.remove(0);
        }
        self.label(raw)
    }

    pub(crate) fn deletion(&self, batch: &mut DeletionBatch) {
        for cluster in &mut batch.clusters {
            let mut labels: Vec<_> = if !cluster.torrent_hashes.is_empty()
                && cluster
                    .torrent_hashes
                    .iter()
                    .all(|hash| self.analytics.torrents.contains_key(hash))
            {
                cluster
                    .torrent_hashes
                    .iter()
                    .filter_map(|hash| self.analytics.torrents.get(hash))
                    .map(|torrent| self.torrent_label(torrent))
                    .collect()
            } else {
                let names: HashSet<_> =
                    cluster.torrent_names.iter().map(String::as_str).collect();
                let matches: Vec<_> = self
                    .analytics
                    .torrents
                    .values()
                    .filter(|torrent| names.contains(torrent.name.as_str()))
                    .collect();
                if matches.len() == cluster.torrent_names.len()
                    && !matches.is_empty()
                    && names.iter().all(|name| {
                        matches
                            .iter()
                            .any(|torrent| torrent.name.as_str() == *name)
                    })
                {
                    matches
                        .iter()
                        .map(|torrent| self.torrent_label(torrent))
                        .collect()
                } else {
                    cluster
                        .tracker_hosts
                        .iter()
                        .map(|host| self.label(host))
                        .collect()
                }
            };
            labels.sort();
            labels.dedup();
            cluster.tracker_hosts = labels;
        }
    }

    pub(crate) fn periods(&self, payload: &mut serde_json::Value) {
        if let Some(periods) = payload.get_mut("periods").and_then(|value| value.as_object_mut()) {
            for period in periods.values_mut() {
                if let Some(torrents) = period.get_mut("torrents").and_then(|value| value.as_array_mut()) {
                    for torrent in torrents {
                        let label = self.member_label(
                            torrent["hash"].as_str(),
                            torrent["name"].as_str().unwrap_or_default(),
                            torrent["tracker"].as_str().unwrap_or_default(),
                        );
                        torrent["tracker"] = serde_json::json!(label);
                    }
                }
                if let Some(points) = period
                    .get_mut("tracker_history")
                    .and_then(|value| value.as_array_mut())
                {
                    for point in points {
                        let Some(trackers) = point["trackers"].as_object() else {
                            continue;
                        };
                        let mut grouped =
                            BTreeMap::<String, crate::model::TrackerHistoryTotals>::new();
                        for (host, totals) in trackers {
                            let label = self.label(host);
                            let entry = grouped.entry(label).or_default();
                            entry.total_net_bytes += i128::from(
                                totals["total_net_bytes"].as_i64().unwrap_or_default(),
                            );
                            entry.regular_net_bytes += i128::from(
                                totals["regular_net_bytes"].as_i64().unwrap_or_default(),
                            );
                            entry.cross_seed_net_bytes += i128::from(
                                totals["cross_seed_net_bytes"].as_i64().unwrap_or_default(),
                            );
                        }
                        point["trackers"] = serde_json::json!(grouped);
                    }
                }
            }
        }
    }

    pub(crate) fn ranking(&self, payload: &mut serde_json::Value) {
        let generated_at = payload.get("generated_at").and_then(serde_json::Value::as_u64);
        if let Some(rows) = payload.get_mut("ranking").and_then(|value| value.as_array_mut()) {
            for row in rows {
                let mut labels = Vec::new();
                if let Some(members) = row.get_mut("members").and_then(|value| value.as_array_mut()) {
                    for member in members {
                        let hash = member
                            .get("hash")
                            .and_then(|value| value.as_str())
                            .map(str::to_owned);
                        // Older dashboard snapshots do not contain this field. Recover it
                        // from analytics so the UI does not need to wait for another run.
                        if member
                            .get("added_on")
                            .and_then(|value| value.as_u64())
                            .unwrap_or_default()
                            == 0
                            && let Some(added_on) = hash
                                .as_deref()
                                .and_then(|hash| self.analytics.torrents.get(hash))
                                .map(|torrent| torrent.added_on)
                        {
                            member["added_on"] = serde_json::json!(added_on);
                        }
                        // Older dashboard snapshots only retain inactivity in days.
                        if member
                            .get("last_activity")
                            .and_then(serde_json::Value::as_u64)
                            .is_none()
                            && let (Some(generated_at), Some(inactive_days)) = (
                                generated_at,
                                member.get("inactive_days").and_then(serde_json::Value::as_f64),
                            )
                            && inactive_days.is_finite()
                            && inactive_days >= 0.0
                        {
                            let inactive_seconds =
                                (inactive_days * crate::util::DAY_IN_SEC as f64).round() as u64;
                            member["last_activity"] = serde_json::json!(
                                generated_at.saturating_sub(inactive_seconds)
                            );
                        }
                        let label = self.member_label(
                            hash.as_deref(),
                            member["name"].as_str().unwrap_or_default(),
                            member["tracker"].as_str().unwrap_or_default(),
                        );
                        member["tracker"] = serde_json::json!(label);
                        labels.push(label);
                    }
                }
                if labels.is_empty()
                    && let Some(hosts) = row["tracker_hosts"].as_array()
                {
                    labels.extend(
                        hosts
                            .iter()
                            .filter_map(|value| value.as_str())
                            .map(|host| self.label(host)),
                    );
                }
                labels.sort();
                labels.dedup();
                row["tracker_hosts"] = serde_json::json!(labels);
            }
        }
        if let Some(batches) = payload.get_mut("deletions").and_then(|value| value.as_array_mut()) {
            for batch in batches {
                if let Ok(mut parsed) = serde_json::from_value::<DeletionBatch>(batch.clone()) {
                    self.deletion(&mut parsed);
                    *batch = serde_json::json!(parsed);
                }
            }
        }
    }
}

#[cfg(test)]
mod tracker_display_tests {
    use super::*;
    use crate::{config::Config, model::TorrentAnalytics};

    fn config() -> Config {
        toml::from_str(
            r#"
            qbittorrent.address = "http://localhost:8080"
            disk_path = "/data"
            managed_categories = ["radarr"]
            "#,
        )
        .unwrap()
    }

    fn torrent(
        name: &str,
        tracker: &str,
        tracker_domains: &[&str],
        is_private: bool,
    ) -> TorrentAnalytics {
        serde_json::from_value(serde_json::json!({
            "name": name,
            "tracker": tracker,
            "category": "radarr",
            "added_on": 1,
            "first_seen_at": 1,
            "last_seen_at": 1,
            "all_time_uploaded_bytes": 0,
            "all_time_downloaded_bytes": 0,
            "last_uploaded_counter": 0,
            "last_downloaded_counter": 0,
            "is_private": is_private,
            "tracker_domains": tracker_domains
        }))
        .unwrap()
    }

    #[test]
    fn ranking_restores_member_dates_for_older_snapshots() {
        let mut analytics = crate::model::AnalyticsState::default();
        let mut saved = torrent("example", "tracker.example", &["tracker.example"], true);
        saved.added_on = 1_700_000_000;
        analytics.torrents.insert("hash".into(), saved);

        let config = config();
        let public_hosts = HashSet::new();
        let display = TrackerDisplay::new(&config, &analytics, &public_hosts);
        let mut payload = serde_json::json!({
            "generated_at": 1_700_432_000_u64,
            "ranking": [{
                "members": [{
                    "hash": "hash",
                    "name": "example",
                    "tracker": "tracker.example",
                    "inactive_days": 5.0
                }]
            }]
        });

        display.ranking(&mut payload);

        assert_eq!(
            payload
                .pointer("/ranking/0/members/0/added_on")
                .and_then(|value| value.as_u64()),
            Some(1_700_000_000)
        );
        assert_eq!(
            payload
                .pointer("/ranking/0/members/0/last_activity")
                .and_then(|value| value.as_u64()),
            Some(1_700_000_000)
        );
    }

    #[test]
    fn announce_associations_apply_to_every_torrent_in_the_group() {
        let mut analytics = crate::model::AnalyticsState::default();
        analytics.torrents.insert(
            "first".into(),
            torrent("first", "c411.org", &["c411.org", "tk.c411.tw"], true),
        );
        analytics.torrents.insert(
            "second".into(),
            torrent("second", "tk.c411.tw", &["c411.org", "tk.c411.tw"], true),
        );
        analytics.torrents.insert(
            "third".into(),
            torrent("third", "tk.c411.tw", &["tk.c411.tw"], true),
        );

        let config = config();
        let public_hosts = HashSet::new();
        let display = TrackerDisplay::new(&config, &analytics, &public_hosts);

        assert_eq!(display.label("c411.org"), "c411.org");
        assert_eq!(display.label("tk.c411.tw"), "c411.org");
        assert_eq!(display.label("c411.tw"), "c411.org");
        assert_eq!(display.torrent_label(&analytics.torrents["third"]), "c411.org");
    }

    #[test]
    fn announce_associations_are_transitive() {
        let mut analytics = crate::model::AnalyticsState::default();
        analytics.torrents.insert(
            "first".into(),
            torrent("first", "c411.org", &["c411.org", "tk.c411.tw"], true),
        );
        analytics.torrents.insert(
            "second".into(),
            torrent("second", "tk.c411.tw", &["c411.org", "tk.c411.tw"], true),
        );
        analytics.torrents.insert(
            "third".into(),
            torrent("third", "tk.c411.tw", &["tk.c411.tw", "other.example"], true),
        );
        analytics.torrents.insert(
            "fourth".into(),
            torrent("fourth", "other.example", &["tk.c411.tw", "other.example"], true),
        );

        let config = config();
        let public_hosts = HashSet::new();
        let display = TrackerDisplay::new(&config, &analytics, &public_hosts);

        assert_eq!(display.label("other.example"), "c411.org");
    }

    #[test]
    fn configured_group_name_overrides_automatic_group_name() {
        let mut analytics = crate::model::AnalyticsState::default();
        analytics.torrents.insert(
            "first".into(),
            torrent("first", "c411.org", &["c411.org", "tk.c411.tw"], true),
        );
        analytics.torrents.insert(
            "second".into(),
            torrent("second", "tk.c411.tw", &["c411.org", "tk.c411.tw"], true),
        );

        let config: Config = toml::from_str(
            r#"
            qbittorrent.address = "http://localhost:8080"
            disk_path = "/data"
            managed_categories = ["radarr"]
            [[trackers]]
            name = "C411"
            hosts = ["c411.org"]
            "#,
        )
        .unwrap();
        let public_hosts = HashSet::new();
        let display = TrackerDisplay::new(&config, &analytics, &public_hosts);

        assert_eq!(display.label("c411.org"), "C411");
        assert_eq!(display.label("tk.c411.tw"), "C411");
    }

    #[test]
    fn repeated_multi_domain_announce_sets_group_tracker_domains() {
        let mut analytics = crate::model::AnalyticsState::default();
        for (hash, primary) in [
            ("first", "tracker.one.com"),
            ("second", "tracker.two.net"),
            ("third", "tracker.three.org"),
        ] {
            analytics.torrents.insert(
                hash.into(),
                torrent(
                    hash,
                    primary,
                    &[
                        "tracker.one.com",
                        "tracker.two.net",
                        "tracker.three.org",
                    ],
                    true,
                ),
            );
        }

        let config = config();
        let public_hosts = HashSet::new();
        let display = TrackerDisplay::new(&config, &analytics, &public_hosts);

        assert_eq!(display.label("tracker.one.com"), "one.com");
        assert_eq!(display.label("tracker.two.net"), "one.com");
        assert_eq!(display.label("tracker.three.org"), "one.com");
    }

    #[test]
    fn a_single_two_domain_announce_pair_does_not_merge_trackers() {
        let mut analytics = crate::model::AnalyticsState::default();
        analytics.torrents.insert(
            "first".into(),
            torrent("first", "one.example", &["one.example", "two.example"], true),
        );
        analytics.torrents.insert(
            "second".into(),
            torrent("second", "two.example", &["two.example"], true),
        );

        let config = config();
        let public_hosts = HashSet::new();
        let display = TrackerDisplay::new(&config, &analytics, &public_hosts);

        assert_eq!(display.label("one.example"), "one.example");
        assert_eq!(display.label("two.example"), "two.example");
    }

    #[test]
    fn one_multi_domain_announce_list_does_not_merge_other_primary_trackers() {
        let mut analytics = crate::model::AnalyticsState::default();
        analytics.torrents.insert(
            "first".into(),
            torrent(
                "first",
                "one.example",
                &["one.example", "two.example", "three.example"],
                true,
            ),
        );
        analytics.torrents.insert(
            "second".into(),
            torrent("second", "two.example", &["two.example"], true),
        );
        analytics.torrents.insert(
            "third".into(),
            torrent("third", "three.example", &["three.example"], true),
        );

        let config = config();
        let public_hosts = HashSet::new();
        let display = TrackerDisplay::new(&config, &analytics, &public_hosts);

        assert_eq!(display.label("one.example"), "one.example");
        assert_eq!(display.label("two.example"), "two.example");
        assert_eq!(display.label("three.example"), "three.example");
    }

    #[test]
    fn large_announce_lists_do_not_merge_public_endpoints_with_private_trackers() {
        let mut analytics = crate::model::AnalyticsState::default();
        analytics.torrents.insert(
            "legacy-ygg".into(),
            torrent(
                "legacy-ygg",
                "tracker.yggreborn.org",
                &[
                    "tracker.yggreborn.org",
                    "tracker.opentrackr.org",
                    "open.stealth.si",
                    "tracker.torrent.eu.org",
                    "tracker.theoks.net",
                    "tracker.srv00.com",
                    "103.251.166.126",
                    "93.158.213.92",
                ],
                true,
            ),
        );

        let config = config();
        let public_hosts = HashSet::new();
        let display = TrackerDisplay::new(&config, &analytics, &public_hosts);

        assert_eq!(display.label("tracker.yggreborn.org"), "yggreborn.org");
        assert_eq!(display.label("tracker.opentrackr.org"), "Public");
        assert_eq!(display.label("103.251.166.126"), "103.251.166.126");
        assert_ne!(display.label("tracker.theoks.net"), "yggreborn.org");
    }

    #[test]
    fn public_torrents_do_not_merge_private_tracker_groups() {
        let mut analytics = crate::model::AnalyticsState::default();
        analytics.torrents.insert(
            "private".into(),
            torrent("private", "private.example", &["private.example"], true),
        );
        analytics.torrents.insert(
            "public".into(),
            torrent("public", "private.example", &["private.example", "public.example"], false),
        );

        let config = config();
        let public_hosts = HashSet::from(["public.example".to_owned()]);
        let display = TrackerDisplay::new(&config, &analytics, &public_hosts);

        assert_eq!(display.label("private.example"), "private.example");
        assert_eq!(display.label("public.example"), "Public");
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

#[cfg(test)]
mod acquisition_display_tests {
    use super::*;

    #[test]
    fn freeleech_metadata_matches_hash_and_addition_time() {
        let acquisitions = [crate::autobrr::Acquisition {
            hash: "matched-hash".into(),
            received_at: 100,
            origin: "autobrr".into(),
            discount: 100,
            release: None,
            added_on: Some(200),
            tracker: None,
            net_at_7d: None,
        }];
        let mut payload = serde_json::json!({
            "ranking": [{
                "members": [
                    {"hash": "matched-hash", "added_on": 200},
                    {"hash": "matched-hash", "added_on": 201},
                    {"hash": "other-hash", "added_on": 200}
                ]
            }]
        });

        add_freeleech_metadata(&mut payload, &acquisitions);

        assert_eq!(
            payload.pointer("/ranking/0/members/0/freeleech_percent").and_then(serde_json::Value::as_u64),
            Some(100)
        );
        assert!(payload.pointer("/ranking/0/members/1/freeleech_percent").is_none());
        assert!(payload.pointer("/ranking/0/members/2/freeleech_percent").is_none());
    }
}
