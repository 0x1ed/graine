use super::*;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
pub(crate) struct ReportFilter {
    criterion: Option<Criterion>,
    tracker: Option<String>,
    media: Option<Media>,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Media {
    TvMovies,
    Music,
    Books,
}

impl Default for Media {
    fn default() -> Self {
        Self::TvMovies
    }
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
    Container,
    Bonus,
    Other,
    Region,
    Group,
    Proper,
    Repack,
    Artists,
    Audio,
    AudioFormat,
    AudioChannels,
    Bitrate,
    RecordLabel,
    LogScore,
    HasCue,
    HasLog,
    ReleaseTags,
    Tags,
    Categories,
}

fn metadata_label(release: &Release, key: &str) -> Option<String> {
    let value = release.metadata.get(key)?;
    let value = match value {
        Value::Null => return None,
        Value::String(value) => value.clone(),
        Value::Number(value) => value.to_string(),
        Value::Bool(value) => if *value { "Yes".into() } else { "No".into() },
        Value::Array(values) => values.iter().filter_map(|value| match value {
            Value::String(value) if !value.trim().is_empty() => Some(value.trim().to_owned()),
            Value::Number(value) => Some(value.to_string()),
            _ => None,
        }).collect::<Vec<_>>().join(" / "),
        Value::Object(_) => return None,
    };
    let value = value.trim().to_owned();
    (!value.is_empty() && value != "—").then_some(value)
}

fn metadata_number(release: &Release, key: &str) -> Option<u64> {
    let value = release.metadata.get(key)?;
    value.as_u64().or_else(|| {
        value.as_str().and_then(|value| {
            value.trim().chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse().ok()
        })
    })
}

fn metadata_true(release: &Release, key: &str) -> bool {
    release.metadata.get(key).and_then(Value::as_bool) == Some(true)
}

fn classify_media(release: &Release) -> Option<Media> {
    let category = metadata_label(release, "categories").unwrap_or_default();
    let filter_name = metadata_label(release, "filter_name").unwrap_or_default();
    let tags = metadata_label(release, "tags").unwrap_or_default();
    let release_tags = metadata_label(release, "release_tags").unwrap_or_default();
    let descriptors = format!(
        "{} {} {} {} {} {}",
        release.category, release.media_type, category, filter_name, tags, release_tags
    ).to_ascii_lowercase();

    if ["book", "ebook", "e-book", "audiobook", "audio book", "readarr", "light novel"]
        .iter().any(|term| descriptors.contains(term))
    {
        return Some(Media::Books);
    }

    let music_metadata = ["artists", "record_label", "log_score"]
        .iter().any(|key| metadata_label(release, key).is_some())
        || metadata_true(release, "has_cue")
        || metadata_true(release, "has_log");
    if descriptors.contains("music")
        || descriptors.contains("lidarr")
        || descriptors.contains("audio")
        || descriptors.contains("album")
        || music_metadata
        || release_tags.to_ascii_lowercase().contains("music")
    {
        return Some(Media::Music);
    }

    let video_metadata = [
        !release.resolution.trim().is_empty(),
        !release.source.trim().is_empty(),
        !release.codec.trim().is_empty(),
        !release.hdr.trim().is_empty(),
        !release.media_type.trim().is_empty(),
        metadata_label(release, "meta_imdb").is_some(),
        metadata_label(release, "meta_tmdb").is_some(),
        metadata_label(release, "meta_tvdb").is_some(),
    ].into_iter().any(|present| present);
    let video_category = ["movie", "movies", "film", "television", "tv", "episode", "season", "series", "anime"]
        .iter().any(|term| descriptors.contains(term));
    (video_metadata || video_category).then_some(Media::TvMovies)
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
            Self::LogScore => metadata_number(release, "log_score").unwrap_or_default(),
            Self::Bitrate => metadata_number(release, "bitrate").unwrap_or_default(),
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
            Container => return metadata_label(release, "container"),
            Bonus => return metadata_label(release, "bonus"),
            Other => return metadata_label(release, "other"),
            Region => return metadata_label(release, "region"),
            Group => return metadata_label(release, "group"),
            Proper => return metadata_label(release, "proper"),
            Repack => return metadata_label(release, "repack"),
            Artists => return metadata_label(release, "artists"),
            Audio => return metadata_label(release, "audio"),
            AudioFormat => return metadata_label(release, "audio_format"),
            AudioChannels => return metadata_label(release, "audio_channels"),
            Bitrate => return metadata_label(release, "bitrate"),
            RecordLabel => return metadata_label(release, "record_label"),
            LogScore => return metadata_label(release, "log_score"),
            HasCue => return metadata_label(release, "has_cue"),
            HasLog => return metadata_label(release, "has_log"),
            ReleaseTags => return metadata_label(release, "release_tags"),
            Tags => return metadata_label(release, "tags"),
            Categories => return metadata_label(release, "categories"),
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
    let media = filter.media.unwrap_or_default();
    for record in db.load_acquisitions()? {
        let (Some(tracker), Some(mut release)) = (record.tracker, record.release) else {
            continue;
        };
        if classify_media(&release) != Some(media) {
            continue;
        }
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
        Some(Criterion::Size | Criterion::Seeders | Criterion::Leechers | Criterion::Year | Criterion::LogScore | Criterion::Bitrate)
    ) {
        rows.sort_by(|a, b| b.trimmed.total_cmp(&a.trimmed).then(b.count.cmp(&a.count)));
    }
    Ok(json!({"trackers":trackers,"rows":rows}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn classifies_books_music_and_video_releases() {
        let mut release = Release::default();
        release.category = "Movies".into();
        release.resolution = "1080p".into();
        assert_eq!(classify_media(&release), Some(Media::TvMovies));

        release.category = "eBook".into();
        release.resolution.clear();
        assert_eq!(classify_media(&release), Some(Media::Books));

        release.category = "Music".into();
        assert_eq!(classify_media(&release), Some(Media::Music));

        release.category = "AudioBook".into();
        assert_eq!(classify_media(&release), Some(Media::Books));
    }

    #[test]
    fn metadata_criteria_read_values_without_typed_fields() {
        let mut release = Release::default();
        release.metadata.insert("container".into(), json!("mkv"));
        release.metadata.insert("audio".into(), json!(["FLAC", "DTS"]));
        release.metadata.insert("has_cue".into(), json!(false));
        assert_eq!(Criterion::Container.label(&release).as_deref(), Some("mkv"));
        assert_eq!(Criterion::Audio.label(&release).as_deref(), Some("FLAC / DTS"));
        assert_eq!(Criterion::HasCue.label(&release).as_deref(), Some("No"));
    }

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
