import { useCallback, useEffect, useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { byteAxis } from "@/lib/tracker";
import { ByteTick } from "@/components/ByteTick";
import { formatNetBytes } from "@/lib/format";
import { translate, useLanguage } from "@/lib/i18n";

type Acquisition = {
  indexer: string; resolution: string; source: string; media_type: string;
  size: number; codec: string; hdr: string; category: string; language: string;
  year: number | null; freeleech: boolean; freeleech_percent: number;
  seeders: number | null; leechers: number | null; net_at_7d: number | null;
};
type Report = { acquisitions: Acquisition[] };
type Sample = Acquisition & { net_at_7d: number };
type Result = { key: string; count: number; average: number };
const MIN_SAMPLE = 5;
const GIB = 1024 ** 3;
const SIZE_EDGES = [2, 10, 40];
const PEER_EDGES = [5, 20, 100];
const CRITERIA = {
  size: "Size", resolution: "Resolution", source: "Source", codec: "Codec",
  hdr: "HDR", media_type: "Type", language: "Language", freeleech: "Freeleech",
  category: "Category", year: "Release year", seeders: "Seeders", leechers: "Leechers",
} as const;
type Criterion = keyof typeof CRITERIA;

function bucket(value: number, edges: number[], unit = "") {
  if (value < edges[0]) return `< ${edges[0]}${unit}`;
  for (let i = 1; i < edges.length; i++) {
    if (value < edges[i]) return `${edges[i - 1]}–${edges[i]}${unit}`;
  }
  return `≥ ${edges[edges.length - 1]}${unit}`;
}

function field(a: Acquisition, criterion: Criterion): string {
  switch (criterion) {
    case "size": return a.size > 0 ? bucket(a.size / GIB, SIZE_EDGES, " GiB") : "—";
    case "freeleech": return `${a.freeleech_percent > 0 ? a.freeleech_percent : a.freeleech ? 100 : 0}%`;
    case "hdr": return a.hdr?.trim() || "No HDR tag";
    case "year": return a.year ? String(a.year) : "—";
    case "seeders": case "leechers": return a[criterion] != null ? bucket(a[criterion], PEER_EDGES) : "—";
    default: return a[criterion]?.trim() || "—";
  }
}

function rank(samples: Sample[], criterion: Criterion): Result[] {
  const groups = new Map<string, { count: number; total: number }>();
  for (const a of samples) {
    const key = field(a, criterion);
    if (key === "—") continue;
    const group = groups.get(key) ?? { count: 0, total: 0 };
    group.count++;
    group.total += a.net_at_7d;
    groups.set(key, group);
  }
  return [...groups].map(([key, { count, total }]) => ({ key, count, average: total / count }))
    .sort((a, b) => b.average - a.average || b.count - a.count || a.key.localeCompare(b.key));
}

function netColor(value: number) {
  return value > 0 ? "text-primary" : value < 0 ? "text-destructive" : "text-muted-foreground";
}

function qualified(row: Result) {
  return row.key !== "—" && row.count >= MIN_SAMPLE;
}

function orderedRows(rows: Result[], criterion: Criterion) {
  const edges = criterion === "size" ? SIZE_EDGES : PEER_EDGES;
  const labels = [0, ...edges].map(value => bucket(value, edges, criterion === "size" ? " GiB" : ""));
  if (criterion === "year") return rows.filter(row => row.key !== "—").sort((a, b) => Number(a.key) - Number(b.key));
  return rows.filter(row => row.key !== "—").sort((a, b) => labels.indexOf(a.key) - labels.indexOf(b.key));
}

function RangeChart({ criterion, rows, best }: { criterion: Criterion; rows: Result[]; best?: Result }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const year = criterion === "year";
  const data = orderedRows(rows, criterion).map(row => ({ ...row, year: Number(row.key), supported: qualified(row) ? row.average : null }));
  if (!data.length) return <p className="py-8 text-center text-sm text-muted-foreground">{t("No seven-day data yet.")}</p>;
  const maxCount = Math.max(...data.map(row => row.count));
  const axis = byteAxis(data.map(row => row.average));
  return <div className="h-[320px] w-full sm:h-[380px]">
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 24, right: 24, bottom: 12, left: 0 }}>
        <CartesianGrid stroke="var(--border)" strokeDasharray="3 5" vertical={false} />
        <XAxis dataKey={year ? "year" : "key"} type={year ? "number" : "category"} domain={year ? ["dataMin - 1", "dataMax + 1"] : undefined} allowDecimals={false} minTickGap={20} tickLine={false} axisLine={false} tickMargin={12} tick={{ fontSize: 11 }} />
        <YAxis ticks={axis.ticks} tickFormatter={axis.format} tickLine={false} axisLine={false} width={axis.width} tickMargin={6} tick={<ByteTick format={axis.format} />} domain={axis.domain} />
        <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeOpacity={0.45} />
        <Tooltip content={({ active, payload }) => {
          const row = payload?.[0]?.payload as Result | undefined;
          if (!active || !row) return null;
          return <div className="rounded-md border bg-popover px-3 py-2 text-sm shadow-sm">
            <div className="font-medium">{row.key}</div>
            <div className="flex justify-between gap-5"><span className="text-muted-foreground">{t("Net")}</span><span className={netColor(row.average)}>{formatNetBytes(row.average)}</span></div>
            <div className="flex justify-between gap-5"><span className="text-muted-foreground">{t("Torrents")}</span><span>{row.count}</span></div>
          </div>;
        }} />
        <Line type="linear" dataKey="supported" stroke="var(--primary)" strokeWidth={2} dot={false} activeDot={false} connectNulls={false} isAnimationActive={false} />
        <Line dataKey="average" stroke="none" isAnimationActive={false} activeDot={false} dot={({ cx, cy, payload }) => {
          const row = payload as Result;
          if (cx == null || cy == null || !row) return <g />;
          const color = qualified(row) ? row.average < 0 ? "var(--destructive)" : "var(--primary)" : "var(--muted-foreground)";
          const radius = 4 + 8 * Math.sqrt(row.count / maxCount);
          return <g key={row.key} opacity={qualified(row) ? 1 : 0.55}>
            <circle cx={cx} cy={cy} r={radius} fill={color} fillOpacity={0.25} stroke={color} strokeWidth={best?.key === row.key ? 2 : 1} />
            <circle cx={cx} cy={cy} r={2.5} fill={color} />
            {data.length <= 12 && <text x={cx} y={cy - radius - 5} fill="var(--muted-foreground)" textAnchor="middle" fontSize={10}>{row.count}</text>}
          </g>;
        }} />
      </LineChart>
    </ResponsiveContainer>
  </div>;
}

function RankedResults({ criterion, rows, best }: { criterion: Criterion; rows: Result[]; best?: Result }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const sorted = [...rows].sort((a, b) => Number(qualified(b)) - Number(qualified(a)) || b.average - a.average || b.count - a.count);
  const max = Math.max(1, ...rows.map(row => Math.abs(row.average)));
  return <div className="overflow-x-auto">
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-muted-foreground">
        <tr><th className="pb-3 font-normal">{t(CRITERIA[criterion])}</th><th className="hidden w-2/5 sm:table-cell" /><th className="pb-3 text-right font-normal">{t("Net")}</th><th className="pb-3 pl-5 text-right font-normal">{t("Torrents")}</th></tr>
      </thead>
      <tbody>{sorted.map(row => <tr key={row.key} className={`${row === best ? "bg-primary/10 font-medium" : ""} ${qualified(row) ? "" : "text-muted-foreground"}`}>
        <td className="max-w-[200px] break-words py-2.5 pl-2 sm:max-w-none">{t(row.key)}</td>
        <td className="hidden px-3 sm:table-cell"><div className="relative h-3 rounded-sm bg-muted/40">
          <div className="absolute inset-y-0 left-1/2 w-px bg-border" />
          <div className={`absolute inset-y-0 rounded-sm ${row.average < 0 ? "bg-destructive" : "bg-primary"} ${qualified(row) ? "opacity-80" : "opacity-30"}`} style={{ width: `${Math.abs(row.average) / max * 50}%`, left: row.average >= 0 ? "50%" : `${50 - Math.abs(row.average) / max * 50}%` }} />
        </div></td>
        <td className={`whitespace-nowrap py-2.5 text-right font-mono tabular-nums ${qualified(row) ? netColor(row.average) : ""}`}>{formatNetBytes(row.average)}</td>
        <td className="py-2.5 pl-5 pr-2 text-right tabular-nums">{row.count}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export default function AutobrrPage() {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [tracker, setTracker] = useState("all");
  const [criterion, setCriterion] = useState<Criterion>("size");
  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/autobrr", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setReport(await response.json() as Report);
      setError("");
    } catch (cause) { setError(String(cause)); }
  }, []);
  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 60_000);
    return () => window.clearInterval(timer);
  }, [refresh]);
  const trackers = useMemo(() => [...new Set((report?.acquisitions ?? []).map(a => a.indexer))].sort(), [report]);
  useEffect(() => { if (tracker !== "all" && !trackers.includes(tracker)) setTracker("all"); }, [tracker, trackers]);
  const acquisitions = useMemo(() => (report?.acquisitions ?? []).filter(a => tracker === "all" || a.indexer === tracker), [report, tracker]);
  const samples = useMemo(() => acquisitions.filter((a): a is Sample => typeof a.net_at_7d === "number" && Number.isFinite(a.net_at_7d)), [acquisitions]);
  const rows = useMemo(() => rank(samples, criterion), [samples, criterion]);
  const best = rows.find(qualified);
  const numeric = criterion === "size" || criterion === "year" || criterion === "seeders" || criterion === "leechers";

  return <section className="space-y-5 pt-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">Autobrr</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">{t("Average net / torrent after 7 days")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {report && <Select value={tracker} onValueChange={setTracker}>
          <SelectTrigger className="w-[180px]" aria-label={t("Tracker")}><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">{t("All trackers")}</SelectItem>{trackers.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}</SelectContent>
        </Select>}
      </div>
    </div>
    {error && <p className="text-sm text-destructive">{error}</p>}
    {!report && !error && <p className="text-sm text-muted-foreground">{t("Loading…")}</p>}
    {report && <>
      <nav className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-lg border p-1" aria-label={t("Criterion")}>
        {(Object.keys(CRITERIA) as Criterion[]).map(key => <Button key={key} size="sm" variant="ghost" aria-pressed={criterion === key} className={`shrink-0 ${criterion === key ? "bg-muted text-foreground" : "text-muted-foreground"}`} onClick={() => setCriterion(key)}>{t(CRITERIA[key])}</Button>)}
      </nav>
      <div className="rounded-lg border bg-card p-4 sm:p-5">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold">{t(CRITERIA[criterion])}</h3>
          {rows.length > 0 && <div className="text-sm">
            {best ? <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1"><span className="text-muted-foreground">{t("Best")}</span><strong>{t(best.key)}</strong><span className={`font-mono ${netColor(best.average)}`}>{formatNetBytes(best.average)}</span><span className="text-xs text-muted-foreground">({best.count} {t("torrents")})</span></div> : <span className="text-muted-foreground">{t("No value with 5+ torrents")}</span>}
          </div>}
        </div>
        {!rows.length ? <p className="py-8 text-center text-sm text-muted-foreground">{t("No seven-day data yet.")}</p> : numeric ? <RangeChart criterion={criterion} rows={rows} best={best} /> : <RankedResults criterion={criterion} rows={rows} best={best} />}
      </div>
    </>}
  </section>;
}
