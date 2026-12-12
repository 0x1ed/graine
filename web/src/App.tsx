import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  RadioTower,
  AlertTriangle,
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  ChevronDown,
  Check,
  GitMerge,
  GitFork,
  Monitor,
  Pencil,
  Clock3,
  Database,
  HardDrive,
  History,
  Info,
  Leaf,
  Moon,
  RefreshCw,
  RotateCcw,
  LockKeyhole,
  X,
  Search,
  Settings,
  Sun,
  Upload,
} from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "@/components/ui/button";
import AutobrrPage from "@/AutobrrPage";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { byteAxis, trackerColor } from "@/lib/tracker";
import { ByteTick } from "@/components/ByteTick";
import { formatBytes, formatDate, formatNetBytes, formatPercent, formatShortDate, netUpload } from "@/lib/format";
import { LanguageContext, initialLanguage, translate, countLabel, useLanguage, type Language } from "@/lib/i18n";
import type {
  DashboardCluster,
  DashboardData,
  ManagementRun,
  PeriodKey,
  TrackerMetric,
} from "@/types";

type Page = "overview" | "storage" | "leaderboard" | "runs" | "autobrr" | "settings";

type RunStatus = {
  can_run: boolean;
  running: boolean;
  started_at: number | null;
  finished_at: number | null;
  completed_cycles: number;
  last_error: string | null;
};

const PERIOD_LABELS: Record<PeriodKey, string> = {
  all: "All time", year: "This year", month: "This month", week: "This week",
};
const TRACKER_METRICS: { value: TrackerMetric; label: string }[] = [
  { value: "total_net_bytes", label: "Total net" },
  { value: "cross_seed_net_bytes", label: "Cross-seed net" },
  { value: "regular_net_bytes", label: "Regular net" },
];

const EMPTY_PERIOD = { torrents: [], tracker_history: [] };

type TrackerRow = { host: string; alias: string; configured: boolean };
type TrackerSettingsData = { rows: TrackerRow[]; groups: Record<string, string[]> };
type Theme = "system" | "light" | "dark";
type Preferences = {
  theme?: Theme | null;
  hide_public_trackers?: boolean | null;
  apply?: boolean | null;
  interval_seconds?: number | null;
  grace_days?: number | null;
  high_watermark?: number | null;
  low_watermark?: number | null;
  managed_categories?: string[] | null;
  qbittorrent_address?: string | null;
  username?: string | null;
  disk_path?: string | null;
  password?: string;
  reset?: boolean;
  webhook_address?: string;
  integrations?: Partial<Record<IntegrationName, IntegrationDraft>>;
};
const INTEGRATIONS = ["autobrr", "sonarr", "radarr"] as const;
type IntegrationName = typeof INTEGRATIONS[number];
type IntegrationDraft = { address: string; api_key: string; filter_ids: number[] | null };
const SERVICE_LABELS = { qbittorrent: "qBittorrent", autobrr: "Autobrr", sonarr: "Sonarr", radarr: "Radarr" } as const;
type ServiceName = keyof typeof SERVICE_LABELS;
const validAddress = (address: string) => /^https?:\/\/[^\s]+$/.test(address.trim());
function integrationDrafts(settings: SettingsData): Record<IntegrationName, IntegrationDraft> {
  return Object.fromEntries(INTEGRATIONS.map(name => [name, { address: settings.integrations[name].address, api_key: "", filter_ids: settings.integrations[name].filter_ids }])) as Record<IntegrationName, IntegrationDraft>;
}
type IntegrationConfig = { address: string; key_locked: boolean; key_set: boolean; last_received_at: number | null; filter_ids: number[] | null };
type IntegrationReport = { connected: boolean | number; callback: string; filters?: { id: number; name: string; selected: boolean; connected: boolean }[] };
type ConnectionStatus = { state: "idle" | "unconfigured" | "checking" | "ok" | "error"; report?: IntegrationReport; error?: string };
const SERVICE_NAMES = Object.keys(SERVICE_LABELS) as ServiceName[];
const ConnectionContext = createContext<{
  statuses: Partial<Record<ServiceName, ConnectionStatus>>;
  check: (name: ServiceName, url: string, body?: unknown) => Promise<boolean>;
  invalidate: (name: ServiceName) => void;
}>({ statuses: {}, check: async () => false, invalidate: () => {} });

function connectionLabel(status: ConnectionStatus | undefined, t: (key: string) => string) {
  if (status?.state === "checking") return t("Testing…");
  if (status?.state === "error") return status.error || t("Connection failed");
  if (status?.state === "unconfigured") return t("Not configured");
  if (status?.state !== "ok") return t("Not tested");
  const connected = status.report?.connected;
  const webhook = typeof connected === "number" ? `${connected} ${t("connected filters")}` : connected === true ? t("Webhook connected") : connected === false ? t("No webhook connected") : "";
  return [t("Connection successful"), status.report?.callback ? webhook : ""].filter(Boolean).join(" · ");
}

function ConnectionDot({ status }: { status?: ConnectionStatus }) {
  const color = status?.state === "ok" ? "bg-emerald-500" : status?.state === "error" ? "bg-red-500" : status?.state === "checking" ? "bg-amber-400 animate-pulse" : "bg-muted-foreground/50";
  return <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${color}`} />;
}

type SettingsData = {
  integrations: Record<IntegrationName, IntegrationConfig>;
  webhook_address: string;
  theme: Theme;
  hide_public_trackers: boolean;
  available_categories: string[];
  apply_locked: boolean;
  password_locked: boolean;
  password_set: boolean;
  management: {
    qbittorrent_address: string;
    username: string;
    disk_path: string;
    apply: boolean;
    interval_seconds: number;
    grace_days: number;
    high_watermark: number;
    low_watermark: number;
    managed_categories: string[];
  };
};
const TrackerContext = createContext<{ groups: Record<string, string[]>; hidePublic: boolean }>({ groups: {}, hidePublic: false });
const isPublic = (name: string) => name.toLowerCase() === "public";
const displayCategory = (category: string) => category.replace(/\.cross$/i, "");

function useSystemTheme(theme: Theme) {
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const dark = theme === "dark" || (theme === "system" && systemDark);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }, [dark]);
}

export default function App() {
  const [language] = useState<Language>(initialLanguage);
  const t = (key: string) => translate(language, key);
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [startingRun, setStartingRun] = useState(false);
  const [runStatus, setRunStatus] = useState<RunStatus | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const lastCompletedRef = useRef<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState<Page>("overview");
  const [trackerPeriod, setTrackerPeriod] = useState<PeriodKey>("all");
  const [trackerMetric, setTrackerMetric] = useState<TrackerMetric>("total_net_bytes");
  const [leaderPeriod, setLeaderPeriod] = useState<PeriodKey>("all");
  const [rankingSearch, setRankingSearch] = useState("");
  const [showAllRuns, setShowAllRuns] = useState(() => {
    try { return localStorage.getItem("graine-all-runs") === "true"; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem("graine-all-runs", String(showAllRuns)); } catch { /* storage unavailable */ }
  }, [showAllRuns]);
  const [trackerSettings, setTrackerSettings] = useState<TrackerSettingsData | null>(null);
  const [trackerError, setTrackerError] = useState("");
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [connectionStatuses, setConnectionStatuses] = useState<Partial<Record<ServiceName, ConnectionStatus>>>({});
  const connectionVersions = useRef<Partial<Record<ServiceName, number>>>({});
  const startupChecked = useRef(false);
  const invalidateConnection = useCallback((name: ServiceName) => {
    connectionVersions.current[name] = (connectionVersions.current[name] ?? 0) + 1;
    setConnectionStatuses(previous => ({ ...previous, [name]: { state: "idle" } }));
  }, []);
  const checkConnection = useCallback(async (name: ServiceName, url: string, body?: unknown) => {
    const version = (connectionVersions.current[name] ?? 0) + 1;
    connectionVersions.current[name] = version;
    const publish = (status: ConnectionStatus) => {
      if (connectionVersions.current[name] === version) setConnectionStatuses(previous => ({ ...previous, [name]: status.state === "checking" ? { ...status, report: previous[name]?.report } : status }));
    };
    publish({ state: "checking" });
    try {
      const response = await fetch(url, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error || `HTTP ${response.status}`);
      if (body === undefined) {
        if (!result || !["ok", "idle", "unconfigured", "error"].includes(result.state)) throw new Error("Invalid connection status");
        publish(result as ConnectionStatus);
        return result.state === "ok";
      }
      publish({ state: "ok", report: result as IntegrationReport });
      return true;
    } catch (reason) {
      publish({ state: "error", error: reason instanceof Error ? reason.message : String(reason) });
      return false;
    }
  }, []);
  useEffect(() => {
    if (startupChecked.current) return;
    startupChecked.current = true;
    for (const name of SERVICE_NAMES) void checkConnection(name, `/api/integrations/status/${name}`);
  }, [checkConnection]);
  const [settingsError, setSettingsError] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const hidePublic = settings?.hide_public_trackers ?? false;
  useSystemTheme(settings?.theme ?? "system");
  const loadSettings = useCallback(async () => {
    try {
      const response = await fetch("/api/settings", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setSettings(await response.json() as SettingsData);
      setSettingsError("");
    } catch (reason) { setSettingsError(String(reason)); }
  }, []);
  useEffect(() => { void loadSettings(); }, [loadSettings]);
  useEffect(() => { if (page === "settings") void loadSettings(); }, [page, loadSettings]);
  const updateSettings = async (patch: Preferences) => {
    if (!settings || savingSettings) return false;
    setSavingSettings(true);
    setSettingsError("");
    try {
      const response = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error || `HTTP ${response.status}`);
      }
      setSettings(await response.json() as SettingsData);
      if (patch.reset) {
        SERVICE_NAMES.forEach(invalidateConnection);
        setSettingsRevision(value => value + 1);
        await Promise.all([loadTrackers(), loadDashboard()]);
      }
      return true;
    } catch (reason) { setSettingsError(String(reason)); return false; }
    finally { setSavingSettings(false); }
  };
  const loadTrackers = useCallback(async () => {
    try {
      const response = await fetch("/api/trackers", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setTrackerSettings(await response.json() as TrackerSettingsData);
      setTrackerError("");
    } catch (reason) { setTrackerError(String(reason)); }
  }, []);
  useEffect(() => { void loadTrackers(); }, [loadTrackers, runStatus?.completed_cycles]);

  const loadDashboard = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const response = await fetch("/api/dashboard", { headers: { Accept: "application/json" } });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error || `Dashboard request failed (${response.status})`);
      }
      const data = await response.json() as DashboardData;
      setDashboard(data);
      setError(null);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Unknown dashboard error";
      setError(message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
    const timer = window.setInterval(() => void loadDashboard(), 60_000);
    return () => window.clearInterval(timer);
  }, [loadDashboard]);

  useEffect(() => {
    let active = true;
    let pending = false;
    const pollStatus = async () => {
      if (pending) return;
      pending = true;
      try {
        const response = await fetch("/api/run/status", { cache: "no-store" });
        if (!response.ok) throw new Error(`Status request failed (${response.status})`);
        const state = await response.json() as RunStatus;
        if (!active) return;
        setRunStatus(state);
        if (lastCompletedRef.current !== null && state.completed_cycles !== lastCompletedRef.current) {
          void loadDashboard();
          setRunError(state.last_error ? translate(language, state.last_error) : null);
        }
        lastCompletedRef.current = state.completed_cycles;
      } catch {
        // Keep the dashboard available if the status endpoint is temporarily unavailable.
      } finally {
        pending = false;
      }
    };
    void pollStatus();
    const timer = window.setInterval(() => void pollStatus(), 1_500);
    return () => { active = false; window.clearInterval(timer); };
  }, [loadDashboard, language]);

  const triggerRun = useCallback(async () => {
    if (!runStatus?.can_run) { await Promise.all([loadDashboard(true), loadTrackers(), loadSettings()]); return; }
    if (runStatus.running || startingRun) return;
    setRunError(null);
    setStartingRun(true);
    try {
      const response = await fetch("/api/run", { method: "POST" });
      if (response.status === 409) {
        setRunStatus((previous) => previous ? { ...previous, running: true } : previous);
        return;
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error || `HTTP ${response.status}`);
      }
      setRunStatus((previous) => previous ? { ...previous, running: true } : previous);
    } catch (reason) {
      setRunError(reason instanceof Error ? reason.message : t("Manual run failed"));
    } finally {
      setStartingRun(false);
    }
  }, [runStatus, startingRun, language, loadDashboard, loadTrackers, loadSettings]);

  const isRunning = startingRun || Boolean(runStatus?.running);

  if (loading) {
    return <PageState title={t("Loading dashboard")} detail={t("Connecting to the Graine API…")} />;
  }

  const run = dashboard?.run;
  const notice = run?.mode === "dry"
    ? { variant: "info" as const, text: t("Dry run — no torrents were removed.") }
    : run?.result === "over_limit"
      ? { variant: "warning" as const, text: t("Disk remains above the high watermark: Graine could not reclaim enough space while keeping torrents within their grace period.") }
      : null;
  const lastRun = run ? `${t("Last execution")} ${formatDate(run.timestamp, language)}` : t("No runs yet");

  return (
    <LanguageContext.Provider value={language}>
    <TrackerContext.Provider value={{ groups: trackerSettings?.groups ?? {}, hidePublic }}>
    <ConnectionContext.Provider value={{ statuses: connectionStatuses, check: checkConnection, invalidate: invalidateConnection }}>
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-[1280px] px-5 pb-10 sm:px-8 lg:px-10">
        <header className="flex min-h-20 flex-wrap items-center justify-between gap-4 border-b border-border py-4">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-lg border bg-muted/40 text-primary">
              <Leaf className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-[26px] font-bold leading-tight tracking-tight">graine</h1>
              <p className="text-xs text-muted-foreground">{t("Torrent storage and transfer statistics")}</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <div className="text-right text-xs text-muted-foreground"><div>{t(isRunning ? "Management running" : "Last execution")}</div><div className="font-medium tabular-nums text-foreground">{run ? formatDate(run.timestamp, language) : "—"}</div></div>
            <Button size="icon" onClick={() => void triggerRun()}
              disabled={isRunning || refreshing}
              title={`${t(runStatus?.can_run ? (isRunning ? "Management running" : "Run management now") : "Refresh dashboard")} · ${lastRun}`}
              aria-label={t(runStatus?.can_run ? (isRunning ? "Management running" : "Run management now") : "Refresh dashboard")}>
              <RefreshCw className={`h-4 w-4 ${isRunning || refreshing ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </header>

        <Tabs value={page} onValueChange={(value) => setPage(value as Page)} className="mt-5">
          <TabsList className="h-auto min-h-10 w-full flex-wrap justify-start gap-1 overflow-visible rounded-lg border border-border bg-transparent p-1 sm:w-auto [&_[data-state=active]]:bg-muted/70 [&_[data-state=active]]:shadow-none">
            <TabsTrigger value="overview" className="gap-2"><Activity className="h-4 w-4" /> {t("Overview")} </TabsTrigger>
            <TabsTrigger value="storage" className="gap-2"><HardDrive className="h-4 w-4" /> {t("Storage")} </TabsTrigger>
            <TabsTrigger value="leaderboard" className="gap-2"><Upload className="h-4 w-4" /> {t("Leaderboard")} </TabsTrigger>
            <TabsTrigger value="runs" className="gap-2"><History className="h-4 w-4" /> {t("History")} </TabsTrigger>
            <TabsTrigger value="autobrr" className="gap-2"><RadioTower className="h-4 w-4" /> Autobrr </TabsTrigger>
            <TabsTrigger value="settings" className="gap-2"><Settings className="h-4 w-4" /> {t("Settings")} </TabsTrigger>
          </TabsList>

          {notice && (
            <div className={`mt-5 flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm ${notice.variant === "warning" ? "border-amber-500/30 bg-amber-500/5 text-amber-800 dark:text-amber-300" : "border-primary/30 bg-primary/5 text-primary"}`}>
              {notice.variant === "warning" ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>{notice.text}</span>
            </div>
          )}
          {runError && (
            <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {t("Manual run failed")}: {runError}
            </div>
          )}
          {error && dashboard && (
            <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              <span>{t("Refresh failed")}: {error}. {t("Showing the last successfully loaded data.")}</span>
              <Button size="sm" variant="outline" onClick={() => void loadDashboard(true)} disabled={refreshing}>Retry</Button>
            </div>
          )}

          <TabsContent value="overview">
            {dashboard ? <Overview
              dashboard={dashboard}
              trackerPeriod={trackerPeriod}
              setTrackerPeriod={setTrackerPeriod}
              trackerMetric={trackerMetric}
              setTrackerMetric={setTrackerMetric}
              rankingSearch={rankingSearch}
              setRankingSearch={setRankingSearch}
            /> : <Card className="mt-5 p-6 text-sm text-muted-foreground">{t("No completed management run has been stored yet.")}</Card>}
          </TabsContent>
          <TabsContent value="storage">
            {dashboard ? <StoragePage dashboard={dashboard} /> : <Card className="mt-5 p-6 text-sm text-muted-foreground">{t("No completed management run has been stored yet.")}</Card>}
          </TabsContent>
          <TabsContent value="leaderboard">
            {dashboard ? <LeaderboardPage
              dashboard={dashboard}
              leaderPeriod={leaderPeriod}
              setLeaderPeriod={setLeaderPeriod}
            /> : <Card className="mt-5 p-6 text-sm text-muted-foreground">{t("No completed management run has been stored yet.")}</Card>}
          </TabsContent>
          <TabsContent value="runs">
            <ExecutionHistoryPage refreshKey={runStatus?.completed_cycles ?? 0} showAll={showAllRuns} setShowAll={setShowAllRuns} />
          </TabsContent>
          <TabsContent value="autobrr">
            <AutobrrPage />
          </TabsContent>
          <TabsContent value="settings">
            <SettingsPage key={settingsRevision} settings={settings} saving={savingSettings} error={settingsError} update={updateSettings} trackers={trackerSettings} trackerError={trackerError} reload={async () => { await Promise.all([loadTrackers(), loadDashboard(), loadSettings()]); }} />
          </TabsContent>
        </Tabs>

      </div>
    </main>
    </ConnectionContext.Provider>
    </TrackerContext.Provider>
    </LanguageContext.Provider>
  );
}

function PageState({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-background px-4 text-foreground">
      <div className="max-w-md text-center">
        <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-xl border bg-muted/50 text-primary"><Leaf className="h-5 w-5" /></div>
        <h1 className="text-2xl font-bold">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{detail}</p>
        {action && <div className="mt-5 flex justify-center">{action}</div>}
      </div>
    </main>
  );
}

function Overview({
  dashboard,
  trackerPeriod,
  setTrackerPeriod,
  trackerMetric,
  setTrackerMetric,
  rankingSearch,
  setRankingSearch,
}: {
  dashboard: DashboardData;
  trackerPeriod: PeriodKey;
  setTrackerPeriod: (value: PeriodKey) => void;
  trackerMetric: TrackerMetric;
  setTrackerMetric: (value: TrackerMetric) => void;
  rankingSearch: string;
  setRankingSearch: (value: string) => void;
}) {
  return (
    <div className="space-y-6 pt-5">
      <TrackerPerformance
        periods={dashboard.periods}
        trackerPeriod={trackerPeriod}
        setTrackerPeriod={setTrackerPeriod}
        trackerMetric={trackerMetric}
        setTrackerMetric={setTrackerMetric}
      />
      <RankingPage rows={dashboard.ranking} search={rankingSearch} onSearch={setRankingSearch} />
    </div>
  );
}

function StoragePage({ dashboard }: { dashboard: DashboardData }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const { run } = dashboard;
  const torrentData = Number(dashboard.reclaimable_bytes || 0) + Number(dashboard.protected_bytes || 0);

  return (
    <div className="space-y-6 pt-5">
      <section className="space-y-3">
        <h2 className="text-2xl font-bold tracking-tight">{t("Disk usage")}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <MetricCard
            icon={<HardDrive className="h-4 w-4" />}
            label={t("Disk used")}
            value={formatPercent(run.disk_used_percent)}
            detail={`${formatBytes(run.disk_used_bytes)} ${language === "fr" ? "sur" : "of"} ${formatBytes(run.disk_total_bytes)}`}
          />
          <MetricCard
            icon={<Database className="h-4 w-4" />}
            label={t("Managed torrent data")}
            value={formatBytes(torrentData)}
            detail={t("Unique data represented by retained completed torrent clusters")}
          />
        </div>
      </section>

      <section>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle>{t("Disk usage history")}</CardTitle>
          </CardHeader>
          <CardContent>
            <DiskHistoryChart history={dashboard.history} />
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-xs text-muted-foreground">
              <LegendDot color="var(--chart-radarr)" label="Radarr" />
              <LegendDot color="var(--chart-sonarr)" label="Sonarr" />
              <LegendDot color="var(--chart-autobrr)" label="Autobrr" />
              <LegendDot color="var(--chart-other)" label={t("Other / unclassified")} />
              <LegendLine color="var(--destructive)" label={t("High watermark")} dashed />
              <LegendLine color="var(--chart-low)" label={t("Low watermark")} dashed />
            </div>
          </CardContent>
        </Card>
      </section>
    </div>
  );
}

function MetricCard({ icon, label, value, detail }: { icon: ReactNode; label: string; value: string; detail: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <div className="flex items-center justify-between gap-2 text-muted-foreground">
          <span className="text-sm font-medium uppercase tracking-wide">{label}</span>
          {icon}
        </div>
        <div className="mt-3 font-mono text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
        <p className="mt-1 min-h-8 text-xs leading-relaxed text-muted-foreground">{detail}</p>
      </CardContent>
    </Card>
  );
}

function DiskHistoryChart({ history }: { history: DashboardData["history"] }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const data = useMemo(() => history.map((entry) => {
    const categories = entry.category_usage || {};
    const categoryBytes = (name: string) => Object.entries(categories)
      .filter(([category]) => category.toLowerCase() === name)
      .reduce((sum, [, bytes]) => sum + Number(bytes || 0), 0);
    const radarr = categoryBytes("radarr");
    const sonarr = categoryBytes("sonarr");
    const autobrr = categoryBytes("autobrr");
    const used = Number(entry.disk_used_bytes || 0);
    const diskTotal = Number(entry.disk_total_bytes || 0);
    const attributed = radarr + sonarr + autobrr;
    const scale = attributed > used && attributed > 0 ? used / attributed : 1;
    const values = {
      Radarr: radarr * scale,
      Sonarr: sonarr * scale,
      Autobrr: autobrr * scale,
    };
    const other = Math.max(0, used - values.Radarr - values.Sonarr - values.Autobrr);
    const ratio = diskTotal > 0 ? 100 / diskTotal : 0;
    return {
      timestamp: entry.timestamp,
      date: formatShortDate(entry.timestamp, language),
      Radarr: values.Radarr * ratio,
      Sonarr: values.Sonarr * ratio,
      Autobrr: values.Autobrr * ratio,
      Other: other * ratio,
      Total: diskTotal > 0 ? used / diskTotal * 100 : 0,
      High: entry.high_watermark_percent || 85,
      Low: entry.low_watermark_percent || 80,
    };
  }), [history, language]);

  if (data.length === 0) return <EmptyState message={t("No history yet.")} />;

  return (
    <div className="h-[310px] w-full pt-2">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 12, left: 2, bottom: 2 }}>
          <CartesianGrid stroke="var(--border)" strokeDasharray="3 5" vertical={false} />
          <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={35} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
          <YAxis domain={[0, 100]} ticks={[0, 20, 40, 60, 80, 100]} tickFormatter={(value: number) => value === 0 ? "" : `${value}%`} tickLine={false} axisLine={false} width={43} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
          <Tooltip content={<DiskTooltip />} />
          <Area type="monotone" dataKey="Radarr" stackId="disk" stroke="var(--chart-radarr)" fill="var(--chart-radarr)" fillOpacity={0.82} strokeWidth={1} />
          <Area type="monotone" dataKey="Sonarr" stackId="disk" stroke="var(--chart-sonarr)" fill="var(--chart-sonarr)" fillOpacity={0.82} strokeWidth={1} />
          <Area type="monotone" dataKey="Autobrr" stackId="disk" stroke="var(--chart-autobrr)" fill="var(--chart-autobrr)" fillOpacity={0.82} strokeWidth={1} />
          <Area type="monotone" dataKey="Other" stackId="disk" stroke="var(--chart-other)" fill="var(--chart-other)" fillOpacity={0.82} strokeWidth={1} />
          <Line type="monotone" dataKey="Total" stroke="var(--foreground)" strokeWidth={1.7} dot={false} activeDot={{ r: 3 }} />
          <ReferenceLine y={data[data.length - 1]?.High} stroke="var(--destructive)" strokeDasharray="5 4" />
          <ReferenceLine y={data[data.length - 1]?.Low} stroke="var(--chart-low)" strokeDasharray="5 4" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function DiskTooltip({ active, payload, label }: { active?: boolean; payload?: Array<{ name: string; value: number; color?: string }>; label?: string }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="mb-1.5 font-medium">{label}</p>
      {payload.filter((item) => item.name !== "High" && item.name !== "Low").map((item) => (
        <div key={item.name} className="flex items-center justify-between gap-6 py-0.5">
          <span className="text-muted-foreground">{t(item.name)}</span>
          <span className="font-mono tabular-nums">{Number(item.value).toFixed(2)}%</span>
        </div>
      ))}
    </div>
  );
}

type SortDirection = "asc" | "desc";
type SortState<Key extends string> = { key: Key; direction: SortDirection };
type RankingSortKey = "rank" | "name" | "category" | "score" | "cost" | "uploaded";
type LeaderboardSortKey = "rank" | "name" | "category" | "activity" | "net";

// Avoid subtracting infinities when comparing clusters with zero removable cost.
function compareNumeric(a: number, b: number): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function nextSort<Key extends string>(previous: SortState<Key>, key: Key, initialDirection: SortDirection): SortState<Key> {
  return { key, direction: previous.key === key ? (previous.direction === "asc" ? "desc" : "asc") : initialDirection };
}

function SortableHead<Key extends string>({
  label, field, sort, onSort, initialDirection = "asc", numeric = false, className = "",
}: {
  label: string;
  field: Key;
  sort: SortState<Key>;
  onSort: (field: Key, initialDirection: SortDirection) => void;
  initialDirection?: SortDirection;
  numeric?: boolean;
  className?: string;
}) {
  const active = sort.key === field;
  const Icon = active ? (sort.direction === "asc" ? ArrowUp : ArrowDown) : ArrowDownUp;
  return (
    <TableHead className={className} aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        className={`group flex w-full items-center gap-1.5 whitespace-nowrap text-left transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${numeric ? "justify-end" : "justify-start"} ${active ? "text-foreground" : ""}`}
        onClick={() => onSort(field, initialDirection)}
      >
        <span>{label}</span>
        <Icon aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 ${active ? "text-primary" : "text-muted-foreground/50 group-hover:text-muted-foreground"}`} />
      </button>
    </TableHead>
  );
}

function RankingPage({
  rows,
  search,
  onSearch,
}: {
  rows: DashboardCluster[];
  search: string;
  onSearch: (value: string) => void;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const { hidePublic } = useContext(TrackerContext);
  const [expandedCluster, setExpandedCluster] = useState<string | null>(null);
  // Keep the same rank numbers as the original score-ordered table after changing display sort.
  const displayRanks = useMemo(() => new Map(
    [...rows]
      .sort((a, b) => compareNumeric(scoreForSort(b), scoreForSort(a)) || a.rank - b.rank)
      .map((cluster, index): [number, number] => [cluster.rank, index + 1]),
  ), [rows]);
  const [sort, setSort] = useState<SortState<RankingSortKey>>({ key: "score", direction: "desc" });
  const sortBy = (key: RankingSortKey, direction: SortDirection) => {
    setSort((previous) => nextSort(previous, key, direction));
    setExpandedCluster(null);
  };
  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matching = rows.filter(cluster => !hidePublic || !cluster.tracker_hosts.length || !cluster.tracker_hosts.every(isPublic)).filter((cluster) => [
      cluster.name,
      cluster.category,
      cluster.tracker_hosts.join(" "),
      cluster.torrent_names.join(" "),
    ].join(" ").toLowerCase().includes(query));
    return matching.sort((a, b) => {
      let result: number;
      switch (sort.key) {
        case "rank": result = compareNumeric(displayRanks.get(a.rank) ?? a.rank, displayRanks.get(b.rank) ?? b.rank); break;
        case "name": result = a.name.localeCompare(b.name, language); break;
        case "category": result = displayCategory(a.category).localeCompare(displayCategory(b.category), language); break;
        case "score": result = compareNumeric(scoreForSort(a), scoreForSort(b)); break;
        case "cost": result = compareNumeric(a.cost_bytes, b.cost_bytes); break;
        case "uploaded": result = compareNumeric(a.uploaded_bytes, b.uploaded_bytes); break;
      }
      return (sort.direction === "asc" ? result : -result) || a.rank - b.rank;
    });
  }, [rows, search, sort, language, displayRanks, hidePublic]);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">{t("Ranking")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("Clusters ranked by score.")}</p>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <input
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            placeholder={t("Search torrent, tracker or category…")}
            aria-label={t("Search ranking")}
            className="h-9 w-[min(320px,80vw)] rounded-md border border-input bg-background pl-9 pr-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      </div>

      <Card className="overflow-hidden">
        {filteredRows.length === 0 ? (
          <EmptyState message={t("No matching clusters.")} />
        ) : (
          <div>
            <Table key={`ranking-${sort.key}-${sort.direction}`} containerClassName="rounded-lg" visibleRows={10.5}>
              <TableHeader className="sticky top-0 z-10 bg-card">
                <TableRow>
                  <SortableHead label="#" field="rank" sort={sort} onSort={sortBy} className="w-12" />
                  <SortableHead label={t("Cluster / torrents")} field="name" sort={sort} onSort={sortBy} className="min-w-[240px]" />
                  <SortableHead label={t("Category")} field="category" sort={sort} onSort={sortBy} />
                  <SortableHead label={t("Score")} field="score" sort={sort} onSort={sortBy} initialDirection="desc" numeric />
                  <SortableHead label={t("Cost")} field="cost" sort={sort} onSort={sortBy} initialDirection="desc" numeric />
                  <SortableHead label={t("Uploaded")} field="uploaded" sort={sort} onSort={sortBy} initialDirection="desc" numeric />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRows.map((cluster, index) => {
                  const key = `${cluster.rank}-${cluster.name}`;
                  const expanded = expandedCluster === key;
                  const inGrace = cluster.status === "GRACE";
                  const graceSeconds = cluster.grace_remaining_seconds;
                  const graceDays = graceSeconds !== undefined && graceSeconds >= 86400;
                  const graceCount = graceSeconds === undefined ? null : Math.ceil(graceSeconds / (graceDays ? 86400 : 3600));
                  const graceTooltip = graceCount === null ? t("Protected by grace period") :
                    `${t("Protected by grace period")} · ${countLabel(language, graceCount, graceDays ? "day" : "hour", graceDays ? "days" : "hours")} ${t(language === "fr" && graceCount === 1 ? "remaining singular" : "remaining")}`;
                  const expandable = cluster.torrent_count > 1;
                  return (
                    <Fragment key={key}>
                      <TableRow className={`h-[60px] ${expandable ? "cursor-pointer" : "hover:bg-transparent"}`} data-ranking-cluster onClick={expandable ? () => setExpandedCluster(expanded ? null : key) : undefined}>
                        <TableCell className="font-mono text-xs text-muted-foreground">{String(displayRanks.get(cluster.rank) ?? index + 1).padStart(2, "0")}</TableCell>
                        <TableCell>
                          {expandable ? (
                            <button type="button" className="flex max-w-[390px] min-w-0 items-center gap-2 text-left focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              aria-expanded={expanded} aria-controls={`cluster-details-${cluster.rank}`} onClick={(event) => { event.stopPropagation(); setExpandedCluster(expanded ? null : key); }}>
                              <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "" : "-rotate-90"}`} />
                              <span className="min-w-0 truncate font-medium" title={cluster.torrent_names.join("\n")}>{cluster.name}</span>
                            </button>
                          ) : (
                            <div className="max-w-[390px] truncate font-medium" title={cluster.name}>{cluster.name}</div>
                          )}
                          <div className={`mt-1 flex max-w-[390px] items-center gap-2 text-xs text-muted-foreground ${expandable ? "pl-6" : ""}`}>
                            <span className="flex min-w-0 flex-wrap gap-x-2 gap-y-1">{cluster.tracker_hosts.filter(name => !hidePublic || !isPublic(name)).map(name => <TrackerLabel key={name} name={name} />)}</span>
                            {inGrace && <span className="inline-flex shrink-0 items-center text-primary" title={graceTooltip} aria-label={graceTooltip}>
                              <Clock3 className="h-3.5 w-3.5" />
                            </span>}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">{displayCategory(cluster.category)}</TableCell>
                        <TableCell className="whitespace-nowrap text-right font-mono font-medium tabular-nums text-foreground">
                          {cluster.score === null ? (Number(cluster.cost_bytes) === 0 ? "∞" : "—") : Number(cluster.score).toFixed(2)}
                        </TableCell>
                        <TableCell className="text-right font-mono tabular-nums text-muted-foreground">{formatBytes(cluster.cost_bytes)}</TableCell>
                        <TableCell className="text-right font-mono tabular-nums text-muted-foreground">{formatBytes(cluster.uploaded_bytes)}</TableCell>
                      </TableRow>
                      {expandable && expanded && <TableRow className="bg-muted/70 hover:bg-muted/70" data-ranking-details>
                        <TableCell colSpan={6} className="pl-8 pr-8 py-1" id={`cluster-details-${cluster.rank}`}>
                          <ClusterDetails cluster={cluster} />
                        </TableCell>
                      </TableRow>}
                    </Fragment>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>
    </section>
  );
}

function ClusterDetails({ cluster }: { cluster: DashboardCluster }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  // Keep one visible entry per logical tracker. Multiple torrents can legitimately
  // belong to the same tracker; their uploaded values are combined, not dropped.
  const byTracker = new Map<string, {
    tracker: string;
    name: string;
    count: number;
    crossSeeds: number;
    uploadedBytes: number;
  }>();
  const { hidePublic } = useContext(TrackerContext);
  for (const member of cluster.members ?? []) {
    if (hidePublic && isPublic(member.tracker)) continue;
    const group = byTracker.get(member.tracker) ?? {
      tracker: member.tracker,
      name: member.name,
      count: 0,
      crossSeeds: 0,
      uploadedBytes: 0,
    };
    // Prefer the original torrent's filename when its tracker has cross-seeds.
    if (!member.is_cross_seed && group.crossSeeds === group.count) {
      group.name = member.name;
    }
    group.count += 1;
    if (member.is_cross_seed) group.crossSeeds += 1;
    group.uploadedBytes += member.uploaded_bytes;
    byTracker.set(member.tracker, group);
  }
  const groups = [...byTracker.values()].sort((a, b) => b.uploadedBytes - a.uploadedBytes);

  return (
    <div className="space-y-2">
      {groups.length ? (
        <div className="divide-y divide-border/60">
          {groups.map((group) => (
            <div key={group.tracker} className="flex min-w-0 items-center justify-between gap-4 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium" title={group.name}>{group.name}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  <TrackerLabel name={group.tracker} />
                  {group.count > 1 ? ` · ${countLabel(language, group.count, "torrent", "torrents")}` : ""}
                  {group.crossSeeds > 0 ? ` · ${t("Cross-seed")}` : ""}
                </div>
              </div>
              <span className="shrink-0 whitespace-nowrap font-mono text-sm tabular-nums text-foreground">
                {formatBytes(group.uploadedBytes)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        // Older stored dashboards have names but no per-torrent tracker mapping.
        <div className="space-y-1 text-sm text-muted-foreground">
          <div className="flex flex-wrap gap-x-2">{cluster.tracker_hosts.filter(name => !hidePublic || !isPublic(name)).map(name => <TrackerLabel key={name} name={name} />)}</div>
          <div>{countLabel(language, cluster.torrent_count, "torrent", "torrents")}</div>
        </div>
      )}
    </div>
  );
}

function scoreForSort(cluster: DashboardCluster): number {
  if (cluster.score !== null) return cluster.score;
  return cluster.cost_bytes === 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
}

function TrackerDot({ name }: { name: string }) {
  return <span aria-hidden="true" className="mr-1.5 inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: trackerColor(name) }} />;
}

function TrackerLabel({ name }: { name: string }) {
  const { groups } = useContext(TrackerContext);
  const domains = groups[name];
  return <span className="inline-flex items-center whitespace-nowrap text-muted-foreground" title={domains?.length ? domains.join("\n") : name}><TrackerDot name={name} />{name}</span>;
}

function Toggle({ checked, onChange, label, disabled = false, hideLabel = false }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean; hideLabel?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className={`inline-flex items-center gap-3 rounded-md text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50`} >
    {!hideLabel && <span>{label}</span>}
    <span aria-hidden="true" className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors ${checked ? "border-primary bg-primary" : "border-border bg-muted"}`}>
      <span className={`absolute left-0.5 top-0.5 h-[18px] w-[18px] rounded-full transition-transform ${checked ? "translate-x-5 bg-primary-foreground" : "bg-muted-foreground"}`} />
    </span>
  </button>;
}

const settingInput = "h-9 rounded-md border border-input bg-background/60 px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const numberInput = `h-8 w-[3rem] rounded-md border border-input bg-background/60 px-1 text-center text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`;

function SettingRow({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 py-3.5">
    <div className="min-w-0 flex-1 basis-52">
      <div className="text-sm font-medium">{label}</div>
      {description && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>}
    </div>
    <div className="min-w-0 max-w-full shrink-0">{children}</div>
  </div>;
}

function SettingsPage({ settings, saving, error, update, trackers, trackerError, reload }: {
  settings: SettingsData | null; saving: boolean; error: string; update: (patch: Preferences) => Promise<boolean>;
  trackers: TrackerSettingsData | null; trackerError: string; reload: () => Promise<void>;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  return <section className="space-y-5 pt-5">
    <h2 className="text-2xl font-bold tracking-tight">{t("Settings")}</h2>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!settings && !error && <p className="text-sm text-muted-foreground">{t("Loading…")}</p>}
    {settings && <SettingsForm key={JSON.stringify([settings.management, settings.password_set, settings.password_locked])} settings={settings} saving={saving} update={update} trackers={trackers} trackerError={trackerError} reload={reload} />}
  </section>;
}

function CategoryPicker({ values, available, onChange, disabled }: { values: string[]; available: string[]; onChange: (values: string[]) => void; disabled: boolean }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const search = query.trim();
  const suggestions = available.filter(name => !values.some(value => value.toLowerCase() === name.toLowerCase()) && name.toLowerCase().includes(search.toLowerCase()));
  const custom = search && !available.some(name => name.toLowerCase() === search.toLowerCase()) && !values.some(name => name.toLowerCase() === search.toLowerCase()) && !search.includes(",");
  const options = [...suggestions.map(name => ({ name, label: name })), ...(custom ? [{ name: search, label: `${t("Add")} “${search}”` }] : [])];
  const add = (name: string) => { if (!disabled && !values.includes(name)) onChange([...values, name]); setQuery(""); setActive(0); setOpen(false); };
  return <div className="relative w-full" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-input bg-background p-1.5 focus-within:ring-2 focus-within:ring-ring">
      {values.map(name => <span key={name} className="inline-flex items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs font-medium">{name}<button type="button" className="rounded text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40" disabled={disabled} title={`${t("Remove")} ${name}`} aria-label={`${t("Remove")} ${name}`} onClick={() => onChange(values.filter(value => value !== name))}><X className="h-3.5 w-3.5" /></button></span>)}
      <input role="combobox" aria-label={t("Managed categories")} aria-expanded={open && options.length > 0} aria-controls={open && options.length ? "managed-category-options" : undefined} aria-activedescendant={open && options[active] ? `managed-category-${active}` : undefined} disabled={disabled} className="min-w-28 flex-1 bg-transparent px-1.5 py-1 text-sm outline-none placeholder:text-muted-foreground" placeholder={t("Add category…")} value={query} onFocus={() => setOpen(true)} onChange={event => { setQuery(event.target.value); setActive(0); setOpen(true); }} onKeyDown={event => {
        if (event.key === "Escape") setOpen(false);
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setOpen(true); setActive(index => Math.max(0, Math.min(options.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)))); }
        if (event.key === "Enter") { event.preventDefault(); if (open && options[active]) add(options[active].name); }
      }} />
    </div>
    {open && options.length > 0 && <div id="managed-category-options" role="listbox" className="absolute z-20 mt-1 max-h-52 w-full overflow-y-auto rounded-md border bg-popover p-1 shadow-lg">
      {options.map((option, index) => <button key={option.name} id={`managed-category-${index}`} role="option" aria-selected={index === active} type="button" className={`block w-full rounded px-2 py-1.5 text-left text-sm ${index === active ? "bg-muted" : "hover:bg-muted/70"}`} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setActive(index)} onClick={() => add(option.name)}>{option.label}</button>)}
    </div>}
  </div>;
}

function SettingsForm({ settings, saving, update, trackers, trackerError, reload }: { settings: SettingsData; saving: boolean; update: (patch: Preferences) => Promise<boolean>; trackers: TrackerSettingsData | null; trackerError: string; reload: () => Promise<void> }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const policy = settings.management;
  const [grace, setGrace] = useState(String(policy.grace_days));
  const [high, setHigh] = useState(String(Math.round(policy.high_watermark * 10000) / 100));
  const [low, setLow] = useState(String(Math.round(policy.low_watermark * 10000) / 100));
  const [interval, setIntervalValue] = useState(String(policy.interval_seconds / 60));
  const [applyChanges, setApplyChanges] = useState(policy.apply);
  const [categories, setCategories] = useState(policy.managed_categories);
  const theme = settings.theme;
  const hidePublic = settings.hide_public_trackers;
  const [address, setAddress] = useState(policy.qbittorrent_address);
  const [username, setUsername] = useState(policy.username);
  const [password, setPassword] = useState("");
  const [diskPath, setDiskPath] = useState(policy.disk_path);
  const [selectedService, setSelectedService] = useState<ServiceName>("qbittorrent");
  const [callback, setCallback] = useState(settings.webhook_address);
  const [drafts, setDrafts] = useState(() => integrationDrafts(settings));
  const connections = useContext(ConnectionContext);
  const changeDraft = (name: IntegrationName, change: Partial<IntegrationDraft>) => {
    if (change.address !== undefined || change.api_key !== undefined) connections.invalidate(name);
    setDrafts(previous => ({ ...previous, [name]: { ...previous[name], ...change } }));
  };
  const [testingQbit, setTestingQbit] = useState(false);
  const testQbit = async () => {
    setTestingQbit(true);
    try {
      await connections.check("qbittorrent", "/api/qbittorrent/test", { address: address.trim(), username: username.trim(), password: password || undefined });
    } finally { setTestingQbit(false); }
  };
  const [confirm, setConfirm] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (confirm) dialog.current?.showModal(); else dialog.current?.close(); }, [confirm]);
  const themes = [{ value: "system", label: "System", icon: Monitor }, { value: "light", label: "Light", icon: Sun }, { value: "dark", label: "Dark", icon: Moon }] as const;
  const patch: Preferences = {};
  if (address.trim() !== policy.qbittorrent_address) patch.qbittorrent_address = address.trim();
  if (username.trim() !== policy.username) patch.username = username.trim();
  if (password && !settings.password_locked) patch.password = password;
  if (diskPath.trim() !== policy.disk_path) patch.disk_path = diskPath.trim();
  if (Number(grace) !== policy.grace_days) patch.grace_days = Number(grace);
  if (Number(high) / 100 !== policy.high_watermark) patch.high_watermark = Number(high) / 100;
  if (Number(low) / 100 !== policy.low_watermark) patch.low_watermark = Number(low) / 100;
  if (Math.round(Number(interval) * 60) !== policy.interval_seconds) patch.interval_seconds = Math.round(Number(interval) * 60);
  if (applyChanges !== policy.apply && !settings.apply_locked) patch.apply = applyChanges;
  if (JSON.stringify(categories) !== JSON.stringify(policy.managed_categories)) patch.managed_categories = categories;
  if (callback.trim() !== settings.webhook_address) patch.webhook_address = callback.trim();
  const integrationChanges: Partial<Record<IntegrationName, IntegrationDraft>> = {};
  for (const name of INTEGRATIONS) {
    const draft = drafts[name];
    const original = settings.integrations[name];
    if (draft.address.trim() !== original.address || draft.api_key || JSON.stringify(draft.filter_ids) !== JSON.stringify(original.filter_ids)) {
      integrationChanges[name] = { ...draft, address: draft.address.trim() };
    }
  }
  if (Object.keys(integrationChanges).length) patch.integrations = integrationChanges;
  const valid = validAddress(callback) && INTEGRATIONS.every(name => !drafts[name].address.trim() || validAddress(drafts[name].address)) && validAddress(address) && !!username.trim() && !!diskPath.trim() && grace !== "" && high !== "" && low !== "" && interval !== "" && Number.isSafeInteger(Number(grace)) && Number(grace) >= 0 && Number(low) >= 0 && Number(high) <= 100 && Number(low) < Number(high) && Math.round(Number(interval) * 60) > 0 && Number.isSafeInteger(Math.round(Number(interval) * 60)) && categories.length > 0;
  const reset = async () => { await update({ reset: true }); };
  const save = async () => {
    if (await update(patch)) {
      setPassword("");
      setDrafts(previous => Object.fromEntries(INTEGRATIONS.map(name => [name, { ...previous[name], api_key: "" }])) as Record<IntegrationName, IntegrationDraft>);
    }
  };
  const inputRow = (label: string, value: string, change: (value: string) => void, description?: string) => <SettingRow label={t(label)} description={description ? t(description) : undefined}>
    <input required aria-label={t(label)} className={`${settingInput} w-56 max-w-full sm:w-64`} value={value} onChange={event => change(event.target.value)} />
  </SettingRow>;
  return <div className="space-y-5">
    <section className="space-y-2">
      <h3 className="text-lg font-semibold">{t("Preferences")}</h3>
      <Card className="divide-y divide-border/50 px-5">
        <SettingRow label={t("Theme")}>
          <div className="flex gap-0.5 rounded-lg border border-border/50 bg-background/50 p-1" role="group" aria-label={t("Theme")}>
            {themes.map(({ value, label, icon: Icon }) => <Button key={value} size="sm" variant="ghost" className={theme === value ? "bg-secondary text-foreground shadow-sm" : "text-muted-foreground"} disabled={saving} aria-pressed={theme === value} onClick={() => { if (theme !== value) void update({ theme: value }); }}><Icon />{t(label)}</Button>)}
          </div>
        </SettingRow>
        <SettingRow label={t("Hide public trackers")} description={t("Hide the Public group from transfer charts and rankings.")}>
          <Toggle label={t("Hide public trackers")} hideLabel checked={hidePublic} disabled={saving} onChange={value => { void update({ hide_public_trackers: value }); }} />
        </SettingRow>
      </Card>
    </section>
    <TrackerGroups data={trackers} error={trackerError} reload={reload} />
    <form className="space-y-5" onSubmit={event => {
      event.preventDefault();
      if (!valid || saving || !Object.keys(patch).length) return;
      void save();
    }}>
      <section className="space-y-2">
        <h3 className="text-lg font-semibold">{t("Integrations")}</h3>
        <nav className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-lg border p-1" aria-label={t("Integrations")}>
          {SERVICE_NAMES.map(name => {
            const status = connections.statuses[name];
            const last = name === "qbittorrent" ? null : settings.integrations[name].last_received_at;
            const label = [connectionLabel(status, t), last ? `${t("Last acquisition")}: ${formatDate(last, language)}` : ""].filter(Boolean).join(" · ");
            return <Button key={name} type="button" size="sm" variant="ghost" aria-pressed={selectedService === name} aria-label={`${SERVICE_LABELS[name]}: ${label}`} title={label} className={`shrink-0 gap-2 ${selectedService === name ? "bg-muted text-foreground" : "text-muted-foreground"}`} onClick={() => setSelectedService(name)}><ConnectionDot status={status} />{SERVICE_LABELS[name]}</Button>;
          })}
        </nav>
        <Card className="px-5">
          <div hidden={selectedService !== "qbittorrent"}>
          <div className="divide-y divide-border/50">
          {inputRow("Address", address, value => { connections.invalidate("qbittorrent"); setAddress(value); })}
          {inputRow("Username", username, value => { connections.invalidate("qbittorrent"); setUsername(value); })}
          <SettingRow label={t("Password")} description={settings.password_locked ? t("Managed externally") : undefined}>
            <input type="password" autoComplete="new-password" aria-label={t("Password")} disabled={settings.password_locked || saving} placeholder={settings.password_locked ? "••••••••" : settings.password_set ? t("Password saved") : t("Enter password")} className={`${settingInput} w-56 max-w-full sm:w-64 disabled:opacity-50`} value={password} onChange={event => { connections.invalidate("qbittorrent"); setPassword(event.target.value); }} />
          </SettingRow>
          </div>
          <div className="flex items-center justify-end gap-3 py-3"><Button variant="outline" type="button" size="sm" disabled={testingQbit || !address.trim() || !username.trim()} onClick={() => void testQbit()}>{t("Test connection")}</Button></div>
          </div>
          {selectedService !== "qbittorrent" && <div className="border-b border-border/50"><SettingRow label={t("Webhook address")} description={t("Graine's address as seen by the connected services.")}>
            <input aria-label={t("Webhook address")} className={`${settingInput} w-56 max-w-full sm:w-64`} value={callback} onChange={event => { INTEGRATIONS.forEach(connections.invalidate); setCallback(event.target.value); }} />
          </SettingRow></div>}
          {INTEGRATIONS.map(name => <div key={name} hidden={selectedService !== name}>
            <IntegrationForm name={name} config={settings.integrations[name]} draft={drafts[name]} change={value => changeDraft(name, value)} callback={callback} apply={policy.apply} dirty={!!integrationChanges[name] || !!patch.webhook_address || patch.apply !== undefined} saving={saving} reload={reload} />
          </div>)}
        </Card>
      </section>
      <section className="space-y-2">
        <h3 className="text-lg font-semibold">{t("Management")}</h3>
        <Card className="divide-y divide-border/50 px-5">
          {inputRow("Managed filesystem", diskPath, setDiskPath, "Filesystem monitored for disk usage.")}
      <SettingRow label={t("Apply changes")} description={t("Enable automatic runs, torrent deletion and integration setup.")}>
        <Toggle label={t("Apply changes")} hideLabel checked={applyChanges} disabled={saving || settings.apply_locked} onChange={setApplyChanges} />
      </SettingRow>
      <SettingRow label={t("Run interval")} description={t("Time between automatic management runs.")}>
        <div className="flex items-center gap-2"><input type="number" min="0.016" step="any" required aria-label={t("Run interval")} className={numberInput} value={interval} onChange={event => setIntervalValue(event.target.value)} /><span className="text-xs text-muted-foreground">{t("minutes")}</span></div>
      </SettingRow>
      <SettingRow label={t("Grace period")} description={t("Minimum seeding time before a torrent can be removed.")}>
        <div className="flex items-center gap-2"><input type="number" min="0" step="1" required aria-label={t("Grace period")} className={numberInput} value={grace} onChange={event => setGrace(event.target.value)} /><span className="text-xs text-muted-foreground">{t("days")}</span></div>
      </SettingRow>
      <SettingRow label={t("Disk usage limits")} description={t("Start removing torrents at the upper limit, stop at the lower limit.")}>
        <div className="flex items-center gap-3">
          <label className="space-y-1 text-xs text-muted-foreground"><span>{t("Upper")}</span><div className="flex items-center gap-1"><input type="number" min="0" max="100" step="any" required className={numberInput} value={high} onChange={event => setHigh(event.target.value)} />%</div></label>
          <label className="space-y-1 text-xs text-muted-foreground"><span>{t("Lower")}</span><div className="flex items-center gap-1"><input type="number" min="0" max="100" step="any" required className={numberInput} value={low} onChange={event => setLow(event.target.value)} />%</div></label>
        </div>
      </SettingRow>
      <div className="space-y-3 py-4">
        <div><div className="text-sm font-medium">{t("Managed categories")}</div><p className="mt-0.5 text-xs text-muted-foreground">{t("Only torrents in these categories and their .cross variants are managed.")}</p></div>
        <CategoryPicker values={categories} available={settings.available_categories ?? []} onChange={setCategories} disabled={saving} />
        {!categories.length && <p className="text-xs text-destructive">{t("Select at least one category.")}</p>}
      </div>
        </Card>
      </section>
      <div className="flex justify-between gap-2">
        <Button type="button" variant="destructive" className="border-0 bg-destructive/[0.15] text-destructive shadow-none hover:bg-destructive/25 hover:text-destructive" disabled={saving} onClick={() => setConfirm(true)}><RotateCcw />{t("Reset settings")}</Button>
        <Button type="submit" disabled={saving || !valid || !Object.keys(patch).length}>{t("Save changes")}</Button>
      </div>
    </form>
    <dialog ref={dialog} aria-labelledby="settings-confirm-title" onCancel={event => { event.preventDefault(); setConfirm(false); }} className="fixed inset-auto left-1/2 top-1/2 m-0 max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border bg-popover p-5 text-foreground shadow-xl backdrop:bg-black/50">
      {confirm && <div className="space-y-4">
        <div><h4 id="settings-confirm-title" className="text-lg font-semibold">{t("Reset settings?")}</h4>
          <p className="mt-1 text-sm text-muted-foreground">{t("Reload the configured settings and discard temporary changes. Password and tracker groups will be kept.")}</p></div>
        <div className="flex items-stretch justify-end gap-2"><Button variant="outline" size="sm" className="h-auto min-h-8 whitespace-normal py-1.5" onClick={() => setConfirm(false)}>{t("Cancel")}</Button><Button size="sm" className="h-auto min-h-8 whitespace-normal py-1.5" variant="destructive" onClick={() => { setConfirm(false); void reset(); }}>{t("Reset settings")}</Button></div>
      </div>}
    </dialog>
  </div>;
}

function IntegrationForm({ name, config, draft, change, callback, apply, dirty, saving, reload }: {
  name: IntegrationName; config: IntegrationConfig; draft: IntegrationDraft; change: (value: Partial<IntegrationDraft>) => void;
  callback: string; apply: boolean; dirty: boolean; saving: boolean; reload: () => Promise<void>;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const { address, api_key: key, filter_ids: filterIds } = draft;
  const connections = useContext(ConnectionContext);
  const report = connections.statuses[name]?.report;
  const [busy, setBusy] = useState(false);
  const valid = validAddress(address) && validAddress(callback);
  const run = async (operation: "inspect" | "connect" | "disconnect") => {
    setBusy(true);
    try {
      const body = operation === "inspect" ? { operation, address: address.trim(), api_key: key || undefined, webhook_address: callback.trim(), filter_ids: filterIds } : { operation };
      if (await connections.check(name, `/api/integrations/${name}`, body) && operation !== "inspect") await reload();
    } finally { setBusy(false); }
  };
  return <div>
    <div className="divide-y divide-border/50">
    <SettingRow label={t("Address")}><input aria-label={t("Address")} className={`${settingInput} w-56 max-w-full sm:w-64`} value={address} disabled={busy || saving} onChange={event => change({ address: event.target.value, filter_ids: null })} /></SettingRow>
    <SettingRow label={t("API key")} description={config.key_locked ? t("Managed externally") : undefined}><input type="password" autoComplete="new-password" aria-label={t("API key")} className={`${settingInput} w-56 max-w-full sm:w-64 disabled:opacity-50`} value={key} disabled={config.key_locked || busy || saving} placeholder={config.key_set ? "••••••••" : ""} onChange={event => change({ api_key: event.target.value })} /></SettingRow>
    {report?.filters && <div className="space-y-2 py-3"><div className="flex items-center justify-between gap-2"><div className="text-sm font-medium">{t("Filters")}</div>{filterIds !== null && <Button type="button" size="sm" variant="ghost" disabled={busy || saving} onClick={() => { change({ filter_ids: null }); connections.invalidate(name); }}>{t("Automatic selection")}</Button>}</div><div className="max-h-64 divide-y divide-border/50 overflow-auto rounded-md border">{report.filters.map(filter => <div key={filter.id} className="flex items-center gap-2 px-3 py-2"><span className="flex-1 text-sm">{filter.name}</span>{filter.connected && <Check className="h-4 w-4 text-primary" aria-label={t("Connected")} />}<Toggle label={filter.name} hideLabel checked={filterIds === null ? filter.selected : filterIds.includes(filter.id)} disabled={busy || saving} onChange={enabled => { const current = filterIds ?? report.filters!.filter(f => f.selected).map(f => f.id); change({ filter_ids: enabled ? [...current, filter.id] : current.filter(id => id !== filter.id) }); }} /></div>)}</div></div>}
    </div>
    <div className="py-3">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {report && !!report.connected && <Button type="button" variant="ghost" size="sm" disabled={busy || saving || !apply || dirty} onClick={() => void run("disconnect")}>{t("Disconnect")}</Button>}
        <Button type="button" variant="outline" size="sm" disabled={busy || saving || !valid} onClick={() => void run("inspect")}>{t("Test connection")}</Button>
        <span title={dirty ? t("Save changes before connecting.") : !apply ? t("Apply changes is off.") : undefined}><Button type="button" size="sm" disabled={busy || saving || !valid || !apply || dirty} onClick={() => void run("connect")}>{t("Connect")}</Button></span>
      </div>
    </div>
  </div>;
}

function TrackerGroups({ data, error, reload }: { data: TrackerSettingsData | null; error: string; reload: () => Promise<void> }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ kind: "merge" | "rename" | "split"; hosts: string[]; name: string } | null>(null);
  const [alias, setAlias] = useState("");
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (editing) dialog.current?.showModal(); else dialog.current?.close(); }, [editing]);
  const grouped = new Map<string, TrackerRow[]>();
  for (const row of data?.rows ?? []) {
    if (isPublic(row.alias)) continue;
    const group = grouped.get(row.alias) ?? [];
    group.push(row); grouped.set(row.alias, group);
  }
  const groups = [...grouped].sort(([a], [b]) => a.localeCompare(b));
  const chosen = groups.filter(([name, members]) => selected.includes(name) && members.every(row => !row.configured));
  const visible = groups.filter(([name, members]) => [name, ...members.map(row => row.host), ...(data?.groups[name] ?? [])].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const begin = (kind: "merge" | "rename" | "split", hosts: string[], name: string) => { setEditing({ kind, hosts, name }); setAlias(name); setSaveError(""); };
  const save = async () => {
    if (!editing) return;
    setSaving(true); setSaveError("");
    try {
      const response = await fetch("/api/trackers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hosts: editing.hosts, alias: editing.kind === "split" ? "" : alias.trim(), split: editing.kind === "split" }) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setSelected([]); setEditing(null); await reload();
    } catch (reason) { setSaveError(String(reason)); } finally { setSaving(false); }
  };
  return <section className="space-y-2">
    <div className="flex items-center justify-between gap-3">
      <div><h3 className="text-lg font-semibold">{t("Tracker groups")}</h3><p className="mt-0.5 text-xs text-muted-foreground">{t("Merge or rename private trackers for display.")}</p></div>
      <span className="text-sm text-muted-foreground">{data ? groups.length : ""}</span>
    </div>
    <Card className="space-y-3 p-5">
      <div className="flex items-center gap-2">
        <div className="relative flex-1"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" /><input aria-label={t("Search trackers…")} value={query} onChange={event => setQuery(event.target.value)} placeholder={t("Search trackers…")} className={`${settingInput} w-full pl-9`} /></div>
        {chosen.length > 0 && <span className="text-xs text-muted-foreground">{chosen.length} {t("selected")}</span>}
        <Button size="icon" variant="outline" title={t("Merge selected trackers")} aria-label={t("Merge selected trackers")} disabled={chosen.length < 2 || saving || !!editing} onClick={() => begin("merge", chosen.flatMap(([, members]) => members.map(row => row.host)), chosen[0][0])}><GitMerge /></Button>
      </div>
      {(error || saveError) && !editing && <p role="alert" className="text-sm text-destructive">{saveError || error}</p>}
      <div className="max-h-[380px] overflow-y-auto rounded-md border border-border/70 bg-background/30">
        {!data && !error ? <EmptyState message={t("Loading…")} /> : visible.length === 0 ? <EmptyState message={t("No tracker groups.")} /> : <ul className="divide-y divide-border/60">{visible.map(([name, members]) => {
          const locked = members.some(row => row.configured);
          const checked = selected.includes(name);
          const domains = [...new Set([...members.map(row => row.host), ...(data?.groups[name] ?? [])])].sort();
          return <li key={name} className={`flex items-center gap-3 px-3 py-2.5 ${checked ? "bg-primary/10" : "hover:bg-muted/40"}`}>
            <button type="button" role="checkbox" aria-checked={checked} aria-label={`${t("Select")} ${name}`} disabled={locked || saving || !!editing} onClick={() => setSelected(previous => checked ? previous.filter(value => value !== name) : [...previous, name])} className={`grid h-5 w-5 place-items-center rounded border transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-30 ${checked ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50 bg-background hover:border-primary"}`}>{checked && <Check className="h-3.5 w-3.5" />}</button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center font-medium text-sm"><TrackerDot name={name} /><span className="truncate" title={name}>{name}</span></div>
              <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">{domains.map(host => <span key={host} className="break-all">{host}</span>)}</div>
            </div>
            <div className="shrink-0">{locked ? <span className="inline-flex p-2 text-muted-foreground" title={t("Managed externally")} aria-label={t("Managed externally")}><LockKeyhole className="h-4 w-4" /></span> : <div className="flex justify-end gap-0.5"><Button variant="ghost" size="icon" className="h-8 w-8" title={t("Rename")} aria-label={`${t("Rename")} ${name}`} disabled={saving || !!editing} onClick={() => begin("rename", members.map(row => row.host), name)}><Pencil /></Button>{members.length > 1 && <Button variant="ghost" size="icon" className="h-8 w-8" title={t("Split")} aria-label={`${t("Split")} ${name}`} disabled={saving || !!editing} onClick={() => begin("split", members.map(row => row.host), name)}><GitFork /></Button>}</div>}</div>
          </li>;
        })}</ul>}
      </div>
    </Card>
    <dialog ref={dialog} aria-labelledby="tracker-dialog-title" onCancel={event => { event.preventDefault(); if (!saving) setEditing(null); }} className="fixed inset-auto left-1/2 top-1/2 m-0 max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border bg-popover p-5 text-foreground shadow-xl backdrop:bg-black/50">
      {editing && <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
        <div><h4 id="tracker-dialog-title" className="text-lg font-semibold">{editing.kind === "merge" ? t("Merge selected trackers?") : editing.kind === "rename" ? `${t("Rename")} ${editing.name}` : `${t("Split tracker group")} ${editing.name}?`}</h4>
          <p className="mt-1 text-sm text-muted-foreground">{t(editing.kind === "merge" ? "Show these trackers as one group." : editing.kind === "rename" ? "Choose a new display name for this tracker." : "Restore separate tracker entries for these domains.")}</p></div>
        {editing.kind !== "rename" && <div className="max-h-32 overflow-auto text-xs text-muted-foreground">{editing.hosts.map(host => <div key={host}>{host}</div>)}</div>}
        {editing.kind !== "split" && <label className="block space-y-1.5 text-sm font-medium"><span>{t("Group name")}</span><input autoFocus aria-label={t("Group name")} value={alias} onChange={event => setAlias(event.target.value)} maxLength={80} required className={`${settingInput} w-full`} /></label>}
        {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
        <div className="flex items-stretch justify-end gap-2"><Button size="sm" className="h-auto min-h-8 whitespace-normal py-1.5" variant="outline" type="button" disabled={saving} onClick={() => setEditing(null)}>{t("Cancel")}</Button><Button size="sm" className="h-auto min-h-8 whitespace-normal py-1.5" type="submit" disabled={saving || (editing.kind !== "split" && (!alias.trim() || isPublic(alias.trim())))}>{t(editing.kind === "split" ? "Split" : editing.kind === "merge" ? "Merge" : "Rename")}</Button></div>
      </form>}
    </dialog>
  </section>;
}

function TrackerPerformance({
  periods,
  trackerPeriod,
  setTrackerPeriod,
  trackerMetric,
  setTrackerMetric,
}: {
  periods: DashboardData["periods"];
  trackerPeriod: PeriodKey;
  setTrackerPeriod: (value: PeriodKey) => void;
  trackerMetric: TrackerMetric;
  setTrackerMetric: (value: TrackerMetric) => void;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const { hidePublic } = useContext(TrackerContext);
  const periodData = periods[trackerPeriod] || EMPTY_PERIOD;
  const trackerNames = useMemo(() => [...new Set(
    periodData.tracker_history.flatMap((point) => Object.keys(point.trackers || {})),
  )].sort(), [periodData.tracker_history]);

  const trackerData = useMemo(() => periodData.tracker_history.map((point) => {
    const row: Record<string, number | string> = {
      timestamp: point.timestamp,
      date: formatShortDate(point.timestamp, language),
    };
    for (const name of trackerNames) {
      row[name] = Number(point.trackers?.[name]?.[trackerMetric] || 0);
    }
    return row;
  }), [periodData.tracker_history, trackerNames, trackerMetric, language]);

  const lastPoint = trackerData[trackerData.length - 1];
  const visibleSeries = trackerNames.filter((name) => !(hidePublic && name.toLowerCase() === "public") && (name.toLowerCase() === "public" || trackerData.some((point) => Number(point[name]) !== 0)))
    .sort((a, b) => Number(lastPoint?.[b] ?? 0) - Number(lastPoint?.[a] ?? 0));
  const axis = byteAxis(trackerData.flatMap(point => visibleSeries.map(name => Number(point[name]))));

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">{t("Tracker performance")}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-muted-foreground" htmlFor="tracker-period">{t("Period")}</label>
          <Select value={trackerPeriod} onValueChange={(value) => setTrackerPeriod(value as PeriodKey)}>
            <SelectTrigger id="tracker-period"><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries(PERIOD_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{t(label)}</SelectItem>)}</SelectContent>
          </Select>
          <label className="text-xs text-muted-foreground" htmlFor="tracker-metric">{t("Metric")}</label>
          <Select value={trackerMetric} onValueChange={(value) => setTrackerMetric(value as TrackerMetric)}>
            <SelectTrigger id="tracker-metric" className="w-[160px]"><SelectValue /></SelectTrigger>
            <SelectContent>{TRACKER_METRICS.map((metric) => <SelectItem key={metric.value} value={metric.value}>{t(metric.label)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <Card>
        <CardContent className="pt-5">
          {trackerData.length === 0 || visibleSeries.length === 0 ? (
            <EmptyState message={t("No tracker activity recorded for this period yet.")} />
          ) : (
            <>
              <div className="h-[280px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={trackerData} margin={{ top: 22, right: 18, left: 0, bottom: 10 }}>
                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 5" vertical={false} />
                    <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={35} tickMargin={12} height={34} tick={{ fill: "var(--muted-foreground)", fontSize: 11 }} />
                    <YAxis ticks={axis.ticks} domain={axis.domain} tickFormatter={axis.format} tickLine={false} axisLine={false} width={axis.width} tickMargin={6} tick={<ByteTick format={axis.format} />} />
                    <ReferenceLine y={0} stroke="var(--border)" />
                    <Tooltip content={<TrackerTooltip metric={trackerMetric} />} />
                    {visibleSeries.map((name) => (
                      <Line key={name} type="monotone" name={name} dataKey={(row: Record<string, number | string>) => Number(row[name])} stroke={trackerColor(name)} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
                {visibleSeries.map((name) => {
                  const last = trackerData[trackerData.length - 1];
                  return (
                    <div key={name} className="flex items-center gap-2 text-xs">
                      <TrackerLabel name={name} />
                      <span className={`font-mono tabular-nums ${Number(last[name]) >= 0 ? "text-primary" : "text-destructive"}`}>{formatNetBytes(Number(last[name]))}</span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
          
        </CardContent>
      </Card>
    </section>
  );
}

function LeaderboardPage({
  dashboard,
  leaderPeriod,
  setLeaderPeriod,
}: {
  dashboard: DashboardData;
  leaderPeriod: PeriodKey;
  setLeaderPeriod: (value: PeriodKey) => void;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const selectedPeriod = dashboard.periods[leaderPeriod] || EMPTY_PERIOD;
  const { hidePublic } = useContext(TrackerContext);
  const [sort, setSort] = useState<SortState<LeaderboardSortKey>>({ key: "net", direction: "desc" });
  const sortBy = (key: LeaderboardSortKey, direction: SortDirection) => {
    setSort((previous) => nextSort(previous, key, direction));
  };
  // The top 100 are always selected by net upload, irrespective of display order.
  const leaders = useMemo(() => {
    const top = selectedPeriod.torrents.filter(torrent => !hidePublic || !isPublic(torrent.tracker))
      .sort((a, b) => compareNumeric((b.net_bytes ?? netUpload(b.uploaded_bytes, b.downloaded_bytes)), (a.net_bytes ?? netUpload(a.uploaded_bytes, a.downloaded_bytes))) || a.hash.localeCompare(b.hash))
      .slice(0, 100)
      .map((torrent, index) => ({ torrent, rank: index + 1 }));
    return top.sort((a, b) => {
      let result: number;
      switch (sort.key) {
        case "rank": result = a.rank - b.rank; break;
        case "name": result = a.torrent.name.localeCompare(b.torrent.name, language); break;
        case "category": result = displayCategory(a.torrent.category).localeCompare(displayCategory(b.torrent.category), language); break;
        case "activity": result = compareNumeric(a.torrent.timestamp, b.torrent.timestamp); break;
        case "net": result = compareNumeric((a.torrent.net_bytes ?? netUpload(a.torrent.uploaded_bytes, a.torrent.downloaded_bytes)), (b.torrent.net_bytes ?? netUpload(b.torrent.uploaded_bytes, b.torrent.downloaded_bytes))); break;
      }
      return (sort.direction === "asc" ? result : -result) || a.rank - b.rank;
    });
  }, [selectedPeriod.torrents, sort, language, hidePublic]);

  const changes = dashboard.rank_changes?.[leaderPeriod] || {};

  return (
    <section className="space-y-3 pt-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">{t("Torrent leaderboard")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("Leaderboard based on net upload.")}</p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-muted-foreground" htmlFor="leader-period">{t("Period")}</label>
          <Select value={leaderPeriod} onValueChange={(value) => setLeaderPeriod(value as PeriodKey)}>
            <SelectTrigger id="leader-period"><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries(PERIOD_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{t(label)}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      <Card className="overflow-hidden">
        {leaders.length === 0 ? (
          <EmptyState message={t("No torrent activity recorded for this period yet.")} />
        ) : (
          <Table key={`leaders-${leaderPeriod}-${sort.key}-${sort.direction}`} containerClassName="rounded-lg" visibleRows={10.5}>
            <TableHeader className="sticky top-0 z-10 bg-card">
              <TableRow>
                <SortableHead label="#" field="rank" sort={sort} onSort={sortBy} className="w-[1%] whitespace-nowrap" />
                <SortableHead label={t("Torrent")} field="name" sort={sort} onSort={sortBy} className="min-w-[260px]" />
                <SortableHead label={t("Category")} field="category" sort={sort} onSort={sortBy} />
                <SortableHead label={t("Last activity")} field="activity" sort={sort} onSort={sortBy} initialDirection="desc" />
                <SortableHead label={t("Net upload")} field="net" sort={sort} onSort={sortBy} initialDirection="desc" numeric />
              </TableRow>
            </TableHeader>
            <TableBody>
              {leaders.map(({ torrent, rank }) => {
                const net = torrent.net_bytes ?? netUpload(torrent.uploaded_bytes, torrent.downloaded_bytes);
                const change = changes[torrent.hash];
                return (
                  <TableRow key={torrent.hash} className="h-[60px]">
                    <TableCell className="whitespace-nowrap font-mono text-xs">
                      <span className="text-muted-foreground">{rank}</span>
                      {change !== undefined && change !== 0 && (
                        <span className={`ml-2 inline-flex items-center gap-0.5 align-middle font-semibold ${change > 0 ? "text-primary" : "text-destructive"}`} title={`${t(leaderPeriod === "all" ? "Since previous execution" : "Since first run in period")}${dashboard.rank_baselines_at?.[leaderPeriod] ? ` (${formatDate(dashboard.rank_baselines_at[leaderPeriod]!, language)})` : ""}: ${t(change > 0 ? "up" : "down")} ${countLabel(language, Math.abs(change), "position", "positions")}`}>
                          {change > 0 ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />}
                          {Math.abs(change)}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="max-w-[400px] truncate font-medium" title={torrent.name}>{torrent.name}</div>
                      <div className="mt-1 text-xs text-muted-foreground"><TrackerLabel name={torrent.tracker} />{torrent.is_cross_seed ? ` · ${t("Cross-seed")}` : ""}</div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{displayCategory(torrent.category)}</TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">{formatDate(torrent.timestamp, language)}</TableCell>
                    <TableCell className={`text-right font-mono tabular-nums ${net >= 0 ? "text-primary" : "text-destructive"}`}>{formatNetBytes(net)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
    </section>
  );
}

function TrackerTooltip({ active, payload, label, metric }: { active?: boolean; payload?: Array<{ name: string; value: number; color?: string }>; label?: string; metric: TrackerMetric }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  if (!active || !payload?.length) return null;
  const metricLabel = TRACKER_METRICS.find((item) => item.value === metric)?.label || "Net";
  return (
    <div className="max-w-[280px] rounded-md border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="mb-1.5 font-medium">{label} · {t(metricLabel)}</p>
      {[...payload].sort((a, b) => b.value - a.value).map((item) => (
        <div key={item.name} className="flex items-center justify-between gap-5 py-0.5">
          <TrackerLabel name={item.name} />
          <span className={`font-mono tabular-nums ${Number(item.value) >= 0 ? "text-primary" : "text-destructive"}`}>{formatNetBytes(Number(item.value))}</span>
        </div>
      ))}
    </div>
  );
}

const RUNS_PAGE_SIZE = 30;
type HistoryFilter = "activity" | "all";

function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) return "—";
  if (milliseconds < 1000) return `${milliseconds} ms`;
  const seconds = Math.round(milliseconds / 100) / 10;
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
}

function ExecutionHistoryPage({ refreshKey, showAll, setShowAll }: { refreshKey: number; showAll: boolean; setShowAll: (value: boolean) => void }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const [runs, setRuns] = useState<ManagementRun[]>([]);
  const filter: HistoryFilter = showAll ? "all" : "activity";
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const load = async () => {
      try {
        const response = await fetch(`/api/runs?limit=${RUNS_PAGE_SIZE}&filter=${filter}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as ManagementRun[];
        if (!active) return;
        setRuns(data);
        setHasMore(data.length === RUNS_PAGE_SIZE);
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, [refreshKey, filter]);

  const loadMore = async () => {
    if (loadingMore || !hasMore || !runs.length) return;
    setLoadingMore(true);
    setError(null);
    try {
      const before = runs[runs.length - 1].id;
      const response = await fetch(`/api/runs?limit=${RUNS_PAGE_SIZE}&before=${before}&filter=${filter}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json() as ManagementRun[];
      setRuns((previous) => [...previous, ...data.filter((item) => !previous.some((old) => old.id === item.id))]);
      setHasMore(data.length === RUNS_PAGE_SIZE);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <section className="space-y-3 pt-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl font-bold tracking-tight">{t("History")}</h2>
        <Toggle checked={showAll} onChange={setShowAll} label={t("Show all runs")} />
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{t("Could not load execution history.")} {error}</p>}
      {loading && runs.length === 0 ? (
        <EmptyState message={t("Loading executions…")} />
      ) : runs.length === 0 ? (
        <Card><EmptyState message={t(filter === "all" ? "No executions recorded yet." : "No matching executions.")} /></Card>
      ) : (
        <div>
          <div className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {runs.map((run) => <ExecutionItem key={run.id} run={run} />)}
          </div>
          {hasMore && (
            <div className="flex justify-center pt-3">
              <Button variant="outline" disabled={loadingMore} onClick={() => void loadMore()}>
                {t(loadingMore ? "Loading executions…" : "Show earlier executions")}
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ExecutionItem({ run }: { run: ManagementRun }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const isArchive = run.trigger === "archive" || run.status === "historical";
  const isPreview = run.mode === "dry" || run.mode === "fixture";
  const batch = run.deletion_batch;
  // One row per inode-linked cluster: a cross-seed never creates a duplicate row.
  const groups = batch?.clusters ?? [];
  const recordedTorrentCount = groups.reduce(
    (total, cluster) => total + (cluster.torrent_names.length || 1), 0,
  );
  const removed = run.summary?.removed_torrents ?? recordedTorrentCount;
  const planned = run.summary?.planned_torrents ?? 0;
  // Display logical data belonging to the deleted groups (unique unlinkable
  // inodes), not the unrelated global `df` delta recorded by older versions.
  const removedData = batch?.estimated_reclaimed_bytes ?? null;
  const statusLabels: Partial<Record<ManagementRun["status"], string>> = {
    running: "Running",
    ok: "Success",
    over_limit: "Storage limit reached",
    error: "Failed",
    interrupted: "Interrupted",
  };
  const triggerLabels: Record<Exclude<ManagementRun["trigger"], "archive">, string> = {
    scheduled: "Automatic", manual: "Manual", once: "Command line",
  };
  const statusLabel = statusLabels[run.status];
  const statusColor = run.status === "ok" ? "text-primary"
    : run.status === "error" || run.status === "interrupted" ? "text-destructive"
      : run.status === "over_limit" ? "text-amber-600 dark:text-amber-400"
        : "text-muted-foreground";
  const expandable = groups.length > 0 || Boolean(run.error);
  const count = isPreview ? planned : removed;
  const countLabel = isPreview
    ? t(count === 1 ? "torrent would be removed" : "torrents would be removed")
    : t(count === 1 ? "torrent removed" : "torrents removed");

  const header = (
    <div className="w-full min-w-0 px-4 py-3">
      <div className="flex min-w-0 items-start justify-between gap-3 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <time className="shrink-0 whitespace-nowrap font-medium tabular-nums text-muted-foreground" dateTime={new Date(run.started_at * 1000).toISOString()}>
            {formatDate(run.started_at, language)}
          </time>
          {isArchive ? (
            <span className="text-muted-foreground">{t("Archived")}</span>
          ) : (
            <>
              {statusLabel && <span className={`font-semibold ${statusColor}`}>{t(statusLabel)}</span>}
              <span className="text-muted-foreground">{t(triggerLabels[run.trigger as keyof typeof triggerLabels])}</span>
              {isPreview && <span className="text-muted-foreground">· {t("Dry run")}</span>}
            </>
          )}
        </div>
        {run.duration_ms !== null && (
          <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">{formatDuration(run.duration_ms)}</span>
        )}
      </div>
      <div className="mt-1.5 flex min-w-0 items-center justify-between gap-3 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-foreground">
            {isArchive && !groups.length
              ? <span className="text-muted-foreground">{t("No recorded deletions")}</span>
              : <><strong className="font-semibold">{count}</strong> <span>{countLabel}</span></>}
          </span>
          {!isPreview && removedData !== null && removed > 0 && (
            <span className="inline-flex items-center gap-2 whitespace-nowrap text-muted-foreground tabular-nums">
              <span className="text-muted-foreground/60">·</span>
              <span>{formatBytes(removedData)}</span>
              <span>{t("data removed")}</span>
            </span>
          )}
        </div>
        {expandable && <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />}
      </div>
    </div>
  );

  return expandable ? (
    <details className="group min-w-0 bg-card">
      <summary className="cursor-pointer list-none hover:bg-muted/30 [&::-webkit-details-marker]:hidden">
        {header}
      </summary>
      <div className="border-t border-border bg-muted/70 px-8 py-1">
        {run.error && (
          <p className="py-2 text-sm text-destructive">{run.error}</p>
        )}
        {groups.length > 0 && (
          <div className="divide-y divide-border/60">
            {groups.map((cluster, index) => {
              const details = [
                displayCategory(cluster.category),
                cluster.tracker_hosts.join(", "),
              ].filter(Boolean).join(" · ");
              return (
                <div key={`${run.id}-${index}`} className="flex min-w-0 items-center justify-between gap-4 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium" title={cluster.torrent_names.join("\n")}>{cluster.name}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" title={details}><span>{displayCategory(cluster.category)}</span>{cluster.tracker_hosts.map(name => <TrackerLabel key={name} name={name} />)}</div>
                  </div>
                  <div className="shrink-0 text-right font-mono text-sm tabular-nums"><div>{formatBytes(cluster.estimated_reclaimed_bytes)}</div><div className="text-xs text-muted-foreground">{t("Score")} {cluster.score?.toFixed(2) ?? "—"}</div></div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </details>
  ) : (
    <div className="min-w-0 bg-card">{header}</div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-sm" style={{ background: color }} />{label}</span>;
}

function LegendLine({ color, label, dashed = false }: { color: string; label: string; dashed?: boolean }) {
  return <span className="inline-flex items-center gap-2"><span className={`w-4 border-t-2 ${dashed ? "border-dashed" : ""}`} style={{ borderColor: color }} />{label}</span>;
}

function EmptyState({ message }: { message: string }) {
  return <div className="grid min-h-32 place-items-center px-4 py-8 text-center text-sm text-muted-foreground">{message}</div>;
}
