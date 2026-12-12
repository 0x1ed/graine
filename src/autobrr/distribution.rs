use super::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
pub(crate) struct ReportFilter {
    criterion: Option<Criterion>,
    tracker: Option<String>,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Criterion {
    Size,
    Resolution,
    Source,
    Codec,
    Hdr,
    MediaType,
    Language,
    Freeleech,
    Category,
    Year,
    Seeders,
    Leechers,
}

fn bucket(n: u64, edges: [u64; 3], unit: &str) -> String {
    let [a, b, c] = edges;
    if n < a {
        format!("< {a}{unit}")
    } else if n < b {
        format!("{a}–{b}{unit}")
    } else if n < c {
        format!("{b}–{c}{unit}")
    } else {
        format!("≥ {c}{unit}")
    }
}

const SIZE_EDGES: [u64; 3] = [2, 10, 40];
const PEER_EDGES: [u64; 3] = [5, 20, 100];
impl Criterion {
    fn position(self, release: &Release) -> u64 {
        match self {
            Self::Size => SIZE_EDGES.partition_point(|edge| *edge <= release.size >> 30) as u64,
            Self::Year => release.year,
            Self::Seeders | Self::Leechers => {
                let count = if matches!(self, Self::Seeders) {
                    release.seeders
                } else {
                    release.leechers
                };
                PEER_EDGES.partition_point(|edge| *edge <= count.unwrap_or_default()) as u64
            }
            _ => 0,
        }
    }

    fn label(self, release: &Release) -> Option<String> {
        use Criterion::*;
        let text = match self {
            Size => {
                return (release.size > 0).then(|| bucket(release.size >> 30, SIZE_EDGES, " GiB"));
            }
            Year => return (release.year > 0).then(|| release.year.to_string()),
            Seeders => return release.seeders.map(|v| bucket(v, PEER_EDGES, "")),
            Leechers => return release.leechers.map(|v| bucket(v, PEER_EDGES, "")),
            Freeleech => {
                return Some(format!(
                    "{}%",
                    if release.freeleech_percent == 0 && release.freeleech {
                        100
                    } else {
                        release.freeleech_percent
                    }
                ));
            }
            Hdr if release.hdr.trim().is_empty() => return Some("No HDR tag".into()),
            Hdr => &release.hdr,
            Resolution => &release.resolution,
            Source => &release.source,
            Codec => &release.codec,
            MediaType => &release.media_type,
            Language => &release.language,
            Category => &release.category,
        }
        .trim();
        (!text.is_empty() && text != "—").then(|| text.to_owned())
    }
}

#[derive(Serialize)]
struct Distribution {
    key: String,
    count: usize,
    min: i64,
    lo: f64,
    trimmed: f64,
    hi: f64,
    max: i64,
}

// Fractional boundary weights keep exactly 90% of the mass even for small groups.
fn summarize(key: String, mut values: Vec<i64>) -> Distribution {
    values.sort_unstable();
    let count = values.len();
    let quartile = |p: f64| {
        let i = (count - 1) as f64 * p;
        let low = values[i.floor() as usize] as f64;
        low + i.fract() * (values[i.ceil() as usize] as f64 - low)
    };
    // Work in twentieths of an observation so both tails have identical weights.
    let sum: i128 = values
        .iter()
        .enumerate()
        .map(|(i, &v)| {
            let start = (20 * i).max(count);
            let end = (20 * (i + 1)).min(19 * count);
            i128::from(v) * end.saturating_sub(start) as i128
        })
        .sum();
    Distribution {
        key,
        count,
        min: values[0],
        lo: quartile(0.25),
        trimmed: sum as f64 / (18 * count) as f64,
        hi: quartile(0.75),
        max: values[count - 1],
    }
}

pub(crate) fn report(cfg: &Config, db: &Database, filter: ReportFilter) -> Result<Value> {
    let analytics = db.load_analytics()?;
    let mut groups = BTreeMap::<(u64, String), Vec<i64>>::new();
    let mut trackers = BTreeSet::new();
    let mut acquisitions = Vec::new();
    for record in db.load_acquisitions()? {
        let (Some(tracker), Some(mut release)) = (record.tracker, record.release) else {
            continue;
        };
        let tracker = analytics
            .torrents
            .get(&record.hash)
            .filter(|t| Some(t.added_on) == record.added_on)
            .map(|t| {
                if crate::config::is_public(t.is_private, &t.tracker, &t.tracker_domains) {
                    "public".to_owned()
                } else {
                    t.tracker.clone()
                }
            })
            .unwrap_or(tracker);
        let label = tracker_label(cfg, &tracker);
        if let Some(criterion) = filter.criterion {
            if cfg.hide_public_trackers && label.eq_ignore_ascii_case("public") {
                continue;
            }
            trackers.insert(label.clone());
            if filter.tracker.as_ref().is_some_and(|t| t != &label) {
                continue;
            }
            if let (Some(net), Some(key)) = (record.net_at_7d, criterion.label(&release)) {
                groups
                    .entry((criterion.position(&release), key))
                    .or_default()
                    .push(net);
            }
        } else {
            // Preserve the original unfiltered response for existing clients.
            release.indexer = label;
            let mut row = serde_json::to_value(release)?;
            row["net_at_7d"] = json!(record.net_at_7d);
            acquisitions.push(row);
        }
    }
    if filter.criterion.is_none() {
        return Ok(json!({"enabled":true,"acquisitions":acquisitions}));
    }
    let mut rows: Vec<_> = groups
        .into_iter()
        .map(|((_, key), v)| summarize(key, v))
        .collect();
    if !matches!(
        filter.criterion,
        Some(Criterion::Size | Criterion::Seeders | Criterion::Leechers | Criterion::Year)
    ) {
        rows.sort_by(|a, b| b.trimmed.total_cmp(&a.trimmed).then(b.count.cmp(&a.count)));
    }
    Ok(json!({"trackers":trackers,"rows":rows}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trims_both_tails_but_retains_range() {
        let mut v = vec![5; 18];
        v.extend([-100, 2000]);
        let r = summarize("codec".into(), v);
        assert_eq!((r.min, r.max, r.trimmed, r.count), (-100, 2000, 5., 20));
        let r = summarize(String::new(), vec![20, 0, 1]);
        assert!((r.trimmed - 18. / 2.7).abs() < 1e-10);
        assert_eq!((r.lo, r.hi), (0.5, 10.5));
        assert_eq!(summarize(String::new(), vec![-7]).trimmed, -7.);
    }
    #[test]
    fn buckets_missing_and_boundary_values() {
        let mut r = Release::default();
        assert_eq!(Criterion::Size.label(&r), None);
        assert_eq!(Criterion::Seeders.label(&r), None);
        r.size = 10 << 30;
        assert_eq!(Criterion::Size.label(&r).as_deref(), Some("10–40 GiB"));
    }
}
