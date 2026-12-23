import { Hint } from "@/components/ui/tooltip";
import { Filter } from "@/components/Filter";
import {
  ChevronLeft,
  ChevronRight,
  HardDrive,
  Monitor,
  Disc,
  Film,
  Sun,
  Clapperboard,
  Languages,
  Gift,
  Folder,
  Calendar,
  ArrowUpFromLine,
  ArrowDownToLine,
} from "lucide-react";

import { useRef, useEffect, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { byteAxis } from "@/lib/tracker";
import { ByteTick } from "@/components/ByteTick";
import { formatNetBytes } from "@/lib/format";
import { translate, useLanguage } from "@/lib/i18n";

type Result = {
  key: string;
  count: number;
  min: number;
  max: number;
  lo: number;
  hi: number;
  trimmed: number;
};
type Report = { trackers: string[]; rows: Result[] };
const MIN_SAMPLE = 5;

type Media = "tv_movies" | "music" | "books";
type Criterion =
  | "size" | "resolution" | "source" | "codec" | "hdr" | "media_type" | "language"
  | "freeleech" | "category" | "year" | "seeders" | "leechers" | "container"
  | "bonus" | "other" | "region" | "group" | "proper" | "repack" | "artists"
  | "audio" | "audio_format" | "audio_channels" | "bitrate" | "record_label"
  | "log_score" | "has_cue" | "has_log" | "release_tags" | "tags" | "categories";

const icons: Record<Criterion, typeof HardDrive> = {
  size: HardDrive,
  resolution: Monitor,
  source: Disc,
  codec: Film,
  hdr: Sun,
  media_type: Clapperboard,
  language: Languages,
  freeleech: Gift,
  category: Folder,
  year: Calendar,
  seeders: ArrowUpFromLine,
  leechers: ArrowDownToLine,
  container: HardDrive,
  bonus: Gift,
  other: Folder,
  region: Languages,
  group: Clapperboard,
  proper: Sun,
  repack: Disc,
  artists: Clapperboard,
  audio: Disc,
  audio_format: Disc,
  audio_channels: Languages,
  bitrate: ArrowUpFromLine,
  record_label: Folder,
  log_score: Calendar,
  has_cue: Gift,
  has_log: Gift,
  release_tags: Folder,
  tags: Folder,
  categories: Folder,
};

const CRITERIA: Record<Media, Criterion[]> = {
  tv_movies: [
    "size", "resolution", "source", "codec", "hdr", "container", "media_type",
    "language", "category", "year", "freeleech", "seeders", "leechers",
    "group", "proper", "repack", "region", "bonus",
  ],
  music: [
    "size", "audio", "audio_format", "audio_channels", "bitrate", "artists",
    "record_label", "log_score", "has_cue", "has_log", "container", "category",
    "language", "year", "freeleech", "seeders", "leechers", "release_tags",
  ],
  books: [
    "size", "media_type", "category", "language", "year", "container", "source",
    "freeleech", "seeders", "leechers", "tags", "release_tags", "other",
  ],
};

const CRITERION_LABELS: Record<Criterion, string> = {
  size: "Size",
  resolution: "Resolution",
  source: "Source",
  codec: "Codec",
  hdr: "HDR",
  media_type: "Type",
  language: "Language",
  freeleech: "Freeleech",
  category: "Category",
  year: "Release year",
  seeders: "Seeders",
  leechers: "Leechers",
  container: "Container",
  bonus: "Bonus",
  other: "Other attributes",
  region: "Region",
  group: "Release group",
  proper: "Proper",
  repack: "Repack",
  artists: "Artists",
  audio: "Audio",
  audio_format: "Audio format",
  audio_channels: "Audio channels",
  bitrate: "Bitrate",
  record_label: "Record label",
  log_score: "Log score",
  has_cue: "CUE file",
  has_log: "Log file",
  release_tags: "Release tags",
  tags: "Tags",
  categories: "Categories",
};

function netColor(value: number) {
  return value > 0 ? "text-primary" : value < 0 ? "text-destructive" : "text-muted-foreground";
}

function qualified(row: Result) {
  return row.key !== "—" && row.count >= MIN_SAMPLE;
}

function RangeChart({ criterion, rows, best }: { criterion: Criterion; rows: Result[]; best?: Result }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const year = criterion === "year";
  const data = rows.map((row) => ({
    ...row,
    year: Number(row.key),
    supported: qualified(row) ? row.trimmed : null,
  }));
  if (!data.length)
    return <p className="py-8 text-center text-sm text-muted-foreground">{t("No seven-day data yet.")}</p>;
  const maxCount = Math.max(...data.map((row) => row.count));
  const axis = byteAxis(data.map((row) => row.trimmed));
  return (
    <div className="h-[min(42vh,380px)] min-h-[280px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 24, right: 24, bottom: 12, left: 0 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 5" vertical={false} />
          <XAxis
            dataKey={year ? "year" : "key"}
            type={year ? "number" : "category"}
            domain={year ? ["dataMin - 1", "dataMax + 1"] : undefined}
            allowDecimals={false}
            minTickGap={20}
            tickLine={false}
            axisLine={false}
            tickMargin={12}
            tick={{ fontSize: 12 }}
          />
          <YAxis
            ticks={axis.ticks}
            tickFormatter={axis.format}
            tickLine={false}
            axisLine={false}
            width={axis.width}
            tickMargin={6}
            tick={<ByteTick format={axis.format} />}
            domain={axis.domain}
          />
          <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.45} />
          <Tooltip
            content={({ active, payload }) => {
              const row = payload?.[0]?.payload as Result | undefined;
              if (!active || !row) return null;
              return (
                <div className="rounded-md border bg-popover px-3 py-2 text-sm shadow-sm">
                  <div className="font-medium">{row.key}</div>
                  <div className="flex justify-between gap-5">
                    <span className="text-muted-foreground">{t("Net")}</span>
                    <span className={netColor(row.trimmed)}>{formatNetBytes(row.trimmed)}</span>
                  </div>
                  <div className="flex justify-between gap-5">
                    <span className="text-muted-foreground">{t("Torrents")}</span>
                    <span>{row.count}</span>
                  </div>
                </div>
              );
            }}
          />
          <Line
            type="linear"
            dataKey="supported"
            stroke="var(--primary)"
            strokeWidth={2}
            dot={false}
            activeDot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
          <Line
            dataKey="trimmed"
            stroke="none"
            isAnimationActive={false}
            activeDot={false}
            dot={({ cx, cy, payload }) => {
              const row = payload as Result;
              if (cx == null || cy == null || !row) return <g />;
              const color = qualified(row)
                ? row.trimmed < 0
                  ? "var(--destructive)"
                  : "var(--primary)"
                : "var(--muted-foreground)";
              const radius = 4 + 8 * Math.sqrt(row.count / maxCount);
              return (
                <g key={row.key} opacity={qualified(row) ? 1 : 0.55}>
                  <circle
                    cx={cx}
                    cy={cy}
                    r={radius}
                    fill={color}
                    fillOpacity={0.25}
                    stroke={color}
                    strokeWidth={best?.key === row.key ? 2 : 1}
                  />
                  <circle cx={cx} cy={cy} r={2.5} fill={color} />
                  {data.length <= 12 && (
                    <text
                      x={cx}
                      y={cy - radius - 5}
                      fill="var(--muted-foreground)"
                      textAnchor="middle"
                      fontSize={10}
                    >
                      {row.count}
                    </text>
                  )}
                </g>
              );
            }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function Spread({ rows, criterion, vertical }: { rows: Result[]; criterion: Criterion; vertical: boolean }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const data = rows;
  const limit = Math.max(1, ...rows.flatMap((r) => [Math.abs(r.min), Math.abs(r.max)]));
  const pos = (x: number) => 50 + (x * 50) / limit;
  const fmt = formatNetBytes;
  const mid = t("Trimmed mean");
  const plot = (r: Result) => {
    const label = [
      r.key,
      "Min " + fmt(r.min),
      "Q1 " + fmt(r.lo),
      mid + " " + fmt(r.trimmed),
      "Q3 " + fmt(r.hi),
      "Max " + fmt(r.max),
    ].join(" · ");
    return (
      <Hint label={label}>
        <div
          tabIndex={0}
          className="whisker"
          style={
            {
              "--start": pos(r.min) + "%",
              "--end": pos(r.max) + "%",
              "--a": pos(r.lo) + "%",
              "--b": pos(r.hi) + "%",
              "--m": pos(r.trimmed) + "%",
            } as React.CSSProperties
          }
          aria-label={label}
        >
          <i />
          <b />
          <em />
        </div>
      </Hint>
    );
  };

  return (
    <div className="spread">
      {vertical ? (
        <div className="candles">
          <div className="range-axis">
            <span>{fmt(limit)}</span>
            <span>0</span>
            <span>{fmt(-limit)}</span>
          </div>
          {data.map((r) => (
            <div key={r.key}>
              <small>{r.count}</small>
              {plot(r)}
              <strong>{translate(language, r.key)}</strong>
            </div>
          ))}
        </div>
      ) : (
        <div className="hbox">
          <div>
            <span>{translate(language, CRITERION_LABELS[criterion])}</span>
            <div className="range-scale">
              <i />
              <span>{fmt(-limit)}</span>
              <span>0</span>
              <span>{fmt(limit)}</span>
            </div>
            <span title={t("5% trimmed from each end")}>{mid}</span>
            <span>{t("Torrents")}</span>
          </div>
          {data.map((r) => (
            <div key={r.key}>
              <strong>{translate(language, r.key)}</strong>
              {plot(r)}
              <span className={netColor(r.trimmed)}>{fmt(r.trimmed)}</span>
              <span>{r.count}</span>
            </div>
          ))}
        </div>
      )}
      <footer>
        <span>
          <i />
          {t("Min \u2013 max")}
        </span>
        <span>
          <b />
          {t("Middle 50%")}
        </span>
        <span>
          <em />
          {mid}
        </span>
      </footer>
    </div>
  );
}

export default function AutobrrPage() {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const strip = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState([false, false]);
  const measure = () => {
    const el = strip.current;
    if (el) setEdges([el.scrollLeft > 1, el.scrollLeft + el.clientWidth < el.scrollWidth - 1]);
  };

  const [tracker, setTracker] = useState("*");
  const [media, setMedia] = useState<Media>("tv_movies");
  const [criterion, setCriterion] = useState<Criterion>("codec");
  const [boxes, setBoxes] = useState(false);
  const [loading, setLoading] = useState(true);
  const hasReport = !!report;
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasReport]);
  useEffect(() => {
    const nav = strip.current;
    const active = nav?.querySelector<HTMLElement>("[aria-pressed=true]");
    if (!nav || !active) return;
    const left = active.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    if (left < 0 || left + active.offsetWidth > nav.clientWidth)
      nav.scrollLeft += left - (nav.clientWidth - active.offsetWidth) / 2;
  }, [criterion, hasReport, media]);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ criterion, media });
    if (tracker !== "*") params.set("tracker", tracker);
    setLoading(true);
    setError("");
    async function refresh() {
      try {
        const response = await fetch("/api/autobrr?" + params, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw Error("HTTP " + response.status);
        const data: Report = await response.json();
        if (controller.signal.aborted) return;
        if (tracker !== "*" && !data.trackers.includes(tracker)) setTracker("*");
        else {
          setReport(data);
          setLoading(false);
        }
        setError("");
      } catch (e) {
        if (!controller.signal.aborted) {
          setLoading(false);
          setError(String(e));
        }
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 60000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [criterion, tracker, media]);
  const trackers = report?.trackers ?? [];
  const rows = report?.rows ?? [];
  const best = rows.filter(qualified).sort((a, b) => b.trimmed - a.trimmed)[0];
  const numeric =
    criterion === "size" || criterion === "year" || criterion === "seeders" ||
    criterion === "leechers" || criterion === "log_score" || criterion === "bitrate";

  return (
    <section className="autobrr-view flex h-full min-h-0 flex-col gap-3">
      <div className="analysis-header">
        <div>
          <h2>{t("Net upload per torrent")}</h2>
          <p className="text-xs text-muted-foreground mt-1">{t("First 7 days after adding each torrent.")}</p>
        </div>
        <div className="filter-bar">
          <div>
            <Filter
              label={t("Media")}
              value={media}
              onChange={(v) => {
                const next = v as Media;
                setMedia(next);
                setTracker("*");
                setReport(null);
                setCriterion(next === "music" ? "audio_format" : next === "books" ? "category" : "codec");
              }}
              options={[
                ["tv_movies", t("TV & Movies")],
                ["music", t("Music")],
                ["books", t("Books")],
              ]}
            />
            {report && (
              <Filter
                label={t("Tracker")}
                value={tracker}
                onChange={setTracker}
                menu
                options={[
                  ["*", t("All trackers")],
                  ...trackers.map((name): [string, string] => [name, name]),
                ]}
              />
            )}
            {numeric && (
              <Filter
                label={t("View")}
                value={boxes ? "boxes" : "trend"}
                onChange={(v) => setBoxes(v === "boxes")}
                options={[
                  ["trend", t("Trimmed mean")],
                  ["boxes", t("Distribution")],
                ]}
              />
            )}
          </div>
        </div>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!report && !error && <p className="text-sm text-muted-foreground">{t("Loading…")}</p>}
      {report && (
        <>
          <div className="analysis autobrr-analysis flex min-h-0 flex-1 flex-col">
            <div className="criteria-strip">
              <button
                aria-label={t("Previous criteria")}
                disabled={!edges[0]}
                onClick={() => strip.current?.scrollBy({ left: -320, behavior: "smooth" })}
              >
                <ChevronLeft size={16} />
              </button>
              <nav ref={strip} onScroll={measure} aria-label={t("Criterion")}>
                {CRITERIA[media].map((key: Criterion) => {
                  const Icon = icons[key];
                  return (
                    <button key={key} aria-pressed={criterion === key} onClick={() => setCriterion(key)}>
                      <Icon size={15} />
                      {t(CRITERION_LABELS[key])}
                    </button>
                  );
                })}
              </nav>
              <button
                aria-label={t("Next criteria")}
                disabled={!edges[1]}
                onClick={() => strip.current?.scrollBy({ left: 320, behavior: "smooth" })}
              >
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="autobrr-results min-w-0">
              {loading ? (
                <p className="text-sm text-muted-foreground">{t("Loading…")}</p>
              ) : error ? null : !rows.length ? (
                <p>{t("No seven-day data yet.")}</p>
              ) : (
                <>
                  {numeric && !boxes ? (
                    <div className="autobrr-chart">
                      <RangeChart criterion={criterion} rows={rows} best={best} />
                    </div>
                  ) : (
                    <Spread criterion={criterion} rows={rows} vertical={numeric} />
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
