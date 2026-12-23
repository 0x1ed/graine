import AutobrrPage from "@/AutobrrPage";
import { ParticleBackground } from "@/components/ParticleBackground";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Sidebar } from "@/components/ui/sidebar";
import { Modal } from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatActivityDate, formatBytes, formatPercent } from "@/lib/format";
import { LanguageContext, initialLanguage, translate, type Language } from "@/lib/i18n";
import { MaterialThemeProvider, useMaterialColorScheme } from "@/lib/material-theme";
import type { DashboardData, PeriodKey, TrackerMetric } from "@/types";
import {
  Activity,
  ListOrdered,
  AlertTriangle,
  HardDrive,
  History,
  Info,
  LogOut,
  Sprout,
  RadioTower,
  RefreshCw,
  Settings,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { TrackerContext } from "@/components/trackers";
import {
  Appearance,
  ConnectionContext,
  ConnectionStatus,
  IntegrationReport,
  Palette,
  Preferences,
  SERVICE_NAMES,
  ServiceName,
  SettingsData,
  Theme,
  TrackerSettingsData,
} from "@/lib/settings";
import { ExecutionHistoryPage } from "@/pages/History";
import { LeaderboardPage } from "@/pages/Leaderboard";
import { TrackerPerformance } from "@/pages/Overview";
import { RankingPage } from "@/pages/Ranking";
import { SettingsPage, type AuthModeUpdate } from "@/pages/settings/Settings";
import { StoragePage } from "@/pages/Storage";
type Page = "ranking" | "leaderboard" | "runs" | "autobrr" | "performance" | "settings";

const navigation = [
  ["performance", "Overview", Activity],
  ["ranking", "Ranking", ListOrdered],
  ["leaderboard", "Leaderboard", Upload],
  ["runs", "History", History],
  ["autobrr", "Autobrr", RadioTower],
  ["settings", "Settings", Settings],
] as const;
type RunStatus = {
  can_run: boolean;
  running: boolean;
  started_at: number | null;
  finished_at: number | null;
  completed_cycles: number;
  last_error: string | null;
};

function useSystemTheme(theme: Theme, palette: Palette) {
  const setMaterialColorScheme = useMaterialColorScheme();
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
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
    setMaterialColorScheme(dark, palette);
  }, [dark, palette, setMaterialColorScheme]);
  return dark;
}

function useBrowserTheme(enabled: boolean, theme: Theme, palette: Palette) {
  const setMaterialColorScheme = useMaterialColorScheme();
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const dark = theme === "dark" || (theme === "system" && systemDark);
  useLayoutEffect(() => {
    if (!enabled) return;
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    document.documentElement.dataset.palette = palette;
    setMaterialColorScheme(dark, palette);

    const favicon = document.getElementById("favicon") as HTMLLinkElement | null;
    if (favicon) {
      const variant = palette === "plum"
        ? (dark ? "plum-dark" : "plum-light")
        : (dark ? "ink-dark" : "ink-light");
      favicon.href = variant === "ink-dark" ? "/favicon.svg" : `/favicon-${variant}.svg`;
    }
  }, [dark, enabled, palette, setMaterialColorScheme]);
}

function Dashboard({
  showLogout = false,
  onAuthModeChanged,
  initialTheme,
  initialPalette,
}: {
  showLogout?: boolean;
  onAuthModeChanged: (status: AuthModeUpdate) => void;
  initialTheme: Theme;
  initialPalette: Palette;
}) {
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
  const [page, setPage] = useState<Page>("performance");
  const [trackerPeriod, setTrackerPeriod] = useState<PeriodKey>("all");
  const [trackerMetric, setTrackerMetric] = useState<TrackerMetric>("total_net_bytes");
  const [leaderPeriod, setLeaderPeriod] = useState<PeriodKey>("all");
  const [rankingSearch, setRankingSearch] = useState("");
  const [showAllRuns, setShowAllRuns] = useState(() => {
    try {
      return localStorage.getItem("graine-all-runs") === "true";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("graine-all-runs", String(showAllRuns));
    } catch {
      /* storage unavailable */
    }
  }, [showAllRuns]);
  const [trackerSettings, setTrackerSettings] = useState<TrackerSettingsData | null>(null);
  const [trackerError, setTrackerError] = useState("");
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [connectionStatuses, setConnectionStatuses] = useState<
    Partial<Record<ServiceName, ConnectionStatus>>
  >({});
  const connectionVersions = useRef<Partial<Record<ServiceName, number>>>({});
  const startupChecked = useRef(false);
  const invalidateConnection = useCallback((name: ServiceName) => {
    connectionVersions.current[name] = (connectionVersions.current[name] ?? 0) + 1;
    setConnectionStatuses((previous) => ({ ...previous, [name]: { state: "idle" } }));
  }, []);
  const checkConnection = useCallback(async (name: ServiceName, url: string, body?: unknown) => {
    const version = (connectionVersions.current[name] ?? 0) + 1;
    connectionVersions.current[name] = version;
    const publish = (status: ConnectionStatus) => {
      if (connectionVersions.current[name] === version)
        setConnectionStatuses((previous) => ({
          ...previous,
          [name]: status.state === "checking" ? { ...status, report: previous[name]?.report } : status,
        }));
    };
    publish({ state: "checking" });
    try {
      const response = await fetch(
        url,
        body === undefined
          ? { cache: "no-store" }
          : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
      );
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error || `HTTP ${response.status}`);
      if (body === undefined) {
        if (!result || !["ok", "idle", "unconfigured", "error"].includes(result.state))
          throw new Error("Invalid connection status");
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
  const [panel, setPanel] = useState("Integrations");
  const [draftPalette, setPalette] = useState<Palette>();
  const [draftTheme, setTheme] = useState<Theme>();
  const palette = draftPalette ?? settings?.palette ?? initialPalette;
  const theme = draftTheme ?? settings?.theme ?? initialTheme;
  const [dirty, setDirty] = useState(false);
  const [destination, setDestination] = useState<Page>();
  const discard = () => {
    setDirty(false);
    setTheme(undefined);
    setPalette(undefined);
    setSettingsRevision((v) => v + 1);
  };
  const navigate = (value: Page) => {
    if (page === value || savingSettings) return;
    if (page === "settings" && dirty) {
      setDestination(value);
      return;
    }
    setPage(value);
  };
  const dark = useSystemTheme(theme, palette);
  useEffect(() => {
    document.documentElement.dataset.palette = palette;
  }, [palette]);
  useEffect(() => {
    const favicon = document.getElementById("favicon") as HTMLLinkElement | null;
    if (!favicon) return;
    const variant =
      palette === "plum"
        ? dark
          ? "plum-dark"
          : "plum-light"
        : dark
          ? "ink-dark"
          : "ink-light";
    favicon.href = variant === "ink-dark" ? "/favicon.svg" : `/favicon-${variant}.svg`;
  }, [dark, palette]);
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [page]);
  const loadSettings = useCallback(async () => {
    try {
      const response = await fetch("/api/settings", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setSettings((await response.json()) as SettingsData);
      setSettingsError("");
    } catch (reason) {
      setSettingsError(String(reason));
    }
  }, []);
  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);
  useEffect(() => {
    if (page === "settings") void loadSettings();
  }, [page, loadSettings]);
  const updateSettings = async (patch: Preferences) => {
    if (!settings || savingSettings) return false;
    setSavingSettings(true);
    setSettingsError("");
    try {
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || `HTTP ${response.status}`);
      }
      setSettings((await response.json()) as SettingsData);
      setTheme(undefined);
      setPalette(undefined);
      if (patch.reset) {
        SERVICE_NAMES.forEach(invalidateConnection);
        setSettingsRevision((value) => value + 1);
        await Promise.all([loadTrackers(), loadDashboard()]);
      }
      return true;
    } catch (reason) {
      setSettingsError(reason instanceof Error ? t(reason.message) : String(reason));
      return false;
    } finally {
      setSavingSettings(false);
    }
  };
  const loadTrackers = useCallback(async () => {
    try {
      const response = await fetch("/api/trackers", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setTrackerSettings((await response.json()) as TrackerSettingsData);
      setTrackerError("");
    } catch (reason) {
      setTrackerError(String(reason));
    }
  }, []);
  useEffect(() => {
    void loadTrackers();
  }, [loadTrackers, runStatus?.completed_cycles]);

  const loadDashboard = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const response = await fetch("/api/dashboard", { headers: { Accept: "application/json" } });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || `Dashboard request failed (${response.status})`);
      }
      const data = (await response.json()) as DashboardData;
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
        const state = (await response.json()) as RunStatus;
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
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [loadDashboard, language]);

  const triggerRun = useCallback(async () => {
    if (!runStatus?.can_run) {
      await Promise.all([loadDashboard(true), loadTrackers(), loadSettings()]);
      return;
    }
    if (runStatus.running || startingRun) return;
    setRunError(null);
    setStartingRun(true);
    try {
      const response = await fetch("/api/run", { method: "POST" });
      if (response.status === 409) {
        setRunStatus((previous) => (previous ? { ...previous, running: true } : previous));
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error || `HTTP ${response.status}`);
      }
      setRunStatus((previous) => (previous ? { ...previous, running: true } : previous));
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
  const notice =
    run?.mode === "dry"
      ? { variant: "info" as const, text: t("Dry run — no torrents were removed.") }
      : run?.result === "over_limit"
        ? {
            variant: "warning" as const,
            text: t(
              "Disk remains above the high watermark: Graine could not reclaim enough space while keeping torrents within their grace period.",
            ),
          }
        : null;
  const lastRun = run ? `${t("Last execution")} ${formatActivityDate(run.timestamp, language)}` : t("No runs yet");

  return (
    <LanguageContext.Provider value={language}>
      <TrackerContext.Provider
        value={{
          groups: trackerSettings?.groups ?? {},
          torrentHosts: dashboard?.torrent_hosts ?? {},
          hidePublic,
        }}
      >
        <ConnectionContext.Provider
          value={{ statuses: connectionStatuses, check: checkConnection, invalidate: invalidateConnection }}
        >
          <Appearance.Provider
            value={{ palette, setPalette, theme, setTheme, panel, setPanel, discard, setDirty }}
          >
            <TooltipProvider delayDuration={250}>
              <main className="dashboard-shell bg-background text-foreground">
                <ParticleBackground enabled={dark && palette === "plum"} />
                <div className="dashboard-content-layer">
                  <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-2 border-b px-[clamp(14px,2vw,36px)] py-2">
                    <div className="flex items-center gap-2">
                      <Sidebar label={t("Navigation")} closeLabel={t("Close")}>
                        {(close) => (
                          <>
                            <div className="flex gap-2.5 items-center px-2 py-2 mb-4 text-xl font-bold tracking-tight">
                              <span className="rounded-lg p-2 text-primary bg-accent">
                                <Sprout size={17} />
                              </span>
                              graine
                            </div>
                            <nav className="grid gap-1" aria-label={t("Navigation")}>
                              {navigation.map(([id, label, Icon]) => (
                                <Button
                                  key={id}
                                  variant="ghost"
                                  className="justify-start gap-3 text-muted-foreground aria-[current=page]:bg-accent aria-[current=page]:text-primary"
                                  aria-current={page === id ? "page" : undefined}
                                  onClick={() => {
                                    close();
                                    navigate(id);
                                  }}
                                >
                                  <Icon />
                                  {t(label)}
                                </Button>
                              ))}
                            </nav>
                            {run && (
                              <button
                                className="usage"
                                onClick={() => {
                                  close();
                                  navigate("performance");
                                }}
                              >
                                <div>
                                  <HardDrive size={15} />
                                  {t("Disk used")} <b>{formatPercent(run.disk_used_percent)}</b>
                                </div>
                                <i>
                                  <em style={{ width: run.disk_used_percent + "%" }} />
                                  <u style={{ left: run.high_watermark_percent + "%" }} />
                                </i>
                                {formatBytes(run.disk_used_bytes)} / {formatBytes(run.disk_total_bytes)}
                              </button>
                            )}
                          </>
                        )}
                      </Sidebar>
                      <h1 className="title">{t(navigation.find(([id]) => id === page)![1])}</h1>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="text-right text-xs text-muted-foreground">
                        <div>{t(isRunning ? "Management running" : "Last execution")}</div>
                        <div className="font-medium tabular-nums text-foreground">
                          {run ? formatActivityDate(run.timestamp, language) : "—"}
                        </div>
                      </div>
                      <Button
                        size="icon"
                        onClick={() => void triggerRun()}
                        disabled={isRunning || refreshing || savingSettings}
                        title={`${t(runStatus?.can_run ? (isRunning ? "Management running" : "Run management now") : "Refresh dashboard")} · ${lastRun}`}
                        aria-label={t(
                          runStatus?.can_run
                            ? isRunning
                              ? "Management running"
                              : "Run management now"
                            : "Refresh dashboard",
                        )}
                      >
                        <RefreshCw className={`h-4 w-4 ${isRunning || refreshing ? "animate-spin" : ""}`} />
                      </Button>
                      {showLogout && (
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          aria-label={t("Sign out")}
                          onClick={() => {
                            void fetch("/api/auth/logout", { method: "POST" }).finally(() => {
                              window.location.replace("/");
                            });
                          }}
                        >
                          <LogOut />
                        </Button>
                      )}
                    </div>
                  </header>

                  <Modal
                    alert
                    open={!!destination}
                    onClose={() => setDestination(undefined)}
                    title={t("Discard changes?")}
                    description={t("Leaving Settings will discard your unsaved changes.")}
                  >
                    <div className="flex justify-end gap-2">
                      <Button variant="outline" onClick={() => setDestination(undefined)}>
                        {t("Cancel")}
                      </Button>
                      <Button
                        variant="destructive"
                        onClick={() => {
                          discard();
                          if (destination) setPage(destination);
                          setDestination(undefined);
                        }}
                      >
                        {t("Discard")}
                      </Button>
                    </div>
                  </Modal>
                  <div className="dashboard-page">
                    <div className="dashboard-notices">
                      {notice && (
                        <div
                          className={`mt-5 flex items-start gap-2 rounded-lg border px-3 py-2.5 text-sm ${notice.variant === "warning" ? "border-amber-500/30 bg-amber-500/5 text-amber-800 dark:text-amber-300" : "border-primary/30 bg-primary/5 text-primary"}`}
                        >
                          {notice.variant === "warning" ? (
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          ) : (
                            <Info className="mt-0.5 h-4 w-4 shrink-0" />
                          )}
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
                          <span>
                            {t("Refresh failed")}: {error}. {t("Showing the last successfully loaded data.")}
                          </span>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void loadDashboard(true)}
                            disabled={refreshing}
                          >
                            {t("Retry")}
                          </Button>
                        </div>
                      )}

                    </div>
                    <div className={`dashboard-view dashboard-view-${page}`}>
                      {page === "ranking" && (
                        dashboard ? (
                          <RankingPage rows={dashboard.ranking} search={rankingSearch} onSearch={setRankingSearch} />
                        ) : (
                          <Card className="grid h-full place-items-center p-6 text-sm text-muted-foreground">
                            {t("No completed management run has been stored yet.")}
                          </Card>
                        )
                      )}
                      {page === "performance" && (
                        dashboard ? (
                          <div className="performance-view">
                            <TrackerPerformance
                              periods={dashboard.periods}
                              trackerPeriod={trackerPeriod}
                              setTrackerPeriod={setTrackerPeriod}
                              trackerMetric={trackerMetric}
                              setTrackerMetric={setTrackerMetric}
                            />
                            <StoragePage dashboard={dashboard} />
                          </div>
                        ) : (
                          <Card className="grid h-full place-items-center p-6 text-sm text-muted-foreground">
                            {t("No completed management run has been stored yet.")}
                          </Card>
                        )
                      )}
                      {page === "leaderboard" && (
                        <>
                          {dashboard ? (
                            <LeaderboardPage
                              dashboard={dashboard}
                              leaderPeriod={leaderPeriod}
                              setLeaderPeriod={setLeaderPeriod}
                            />
                          ) : (
                            <Card className="grid h-full place-items-center p-6 text-sm text-muted-foreground">
                              {t("No completed management run has been stored yet.")}
                            </Card>
                          )}
                        </>
                      )}
                      {page === "runs" && (
                        <>
                          <ExecutionHistoryPage
                            refreshKey={runStatus?.completed_cycles ?? 0}
                            showAll={showAllRuns}
                            setShowAll={setShowAllRuns}
                          />
                        </>
                      )}
                      {page === "autobrr" && (
                        <>
                          <AutobrrPage />
                        </>
                      )}
                      {page === "settings" && (
                        <>
                          <SettingsPage
                            key={settingsRevision}
                            settings={settings}
                            saving={savingSettings}
                            error={settingsError}
                            update={updateSettings}
                            trackers={trackerSettings}
                            trackerError={trackerError}
                            reload={async () => {
                              await Promise.all([loadTrackers(), loadDashboard(), loadSettings()]);
                            }}
                            onAuthModeChanged={onAuthModeChanged}
                          />
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </main>
            </TooltipProvider>
          </Appearance.Provider>
        </ConnectionContext.Provider>
      </TrackerContext.Provider>
    </LanguageContext.Provider>
  );
}

function PageState({ title, detail, action }: { title: string; detail: string; action?: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-background px-4 text-foreground">
      <div className="max-w-md text-center">
        <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-xl border bg-muted/50 text-primary">
          <Sprout className="h-5 w-5" />
        </div>
        <h1 className="text-2xl font-bold">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{detail}</p>
        {action && <div className="mt-5 flex justify-center">{action}</div>}
      </div>
    </main>
  );
}

type AuthStatus = {
  enabled: boolean;
  authenticated: boolean;
  mode: "local" | "oidc" | "none";
  local_enabled: boolean;
  oidc_enabled: boolean;
  oidc_auto_redirect: boolean;
  theme: Theme;
  palette: Palette;
};

function AuthGate() {
  const language = initialLanguage();
  const t = (key: string) => translate(language, key);
  const [status, setStatus] = useState<AuthStatus | null>(null);
  useBrowserTheme(
    status !== null && status.enabled && !status.authenticated,
    status?.theme ?? "system",
    status?.palette ?? "ink",
  );
  const [serviceError, setServiceError] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(
    new URLSearchParams(window.location.search).has("auth_error")
      ? t("Sign-in could not be completed. Try again.")
      : "",
  );
  const returnedFromOidc = new URLSearchParams(window.location.search).get("login") === "1";

  useEffect(() => {
    document.documentElement.lang = language;
    let active = true;
    void fetch("/api/auth/status", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) {
          if (response.status === 404) {
            throw new Error(t("The backend is missing the authentication endpoint. Rebuild and restart it from this branch."));
          }
          throw new Error(`HTTP ${response.status}`);
        }
        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().includes("json")) {
          throw new Error(t("The auth status endpoint did not return JSON. Check the Graine backend version and API proxy."));
        }
        return (await response.json()) as AuthStatus;
      })
      .then((value) => {
        if (active) setStatus(value);
      })
      .catch((reason) => {
        if (!active) return;
        const detail = reason instanceof Error ? reason.message : String(reason);
        setServiceError(
          detail === "Failed to fetch"
            ? t("Cannot reach the Graine backend. Start it and check GRAINE_API_TARGET.")
            : detail,
        );
      });
    return () => {
      active = false;
    };
  }, [language]);

  useEffect(() => {
    if (!status?.enabled || status.mode !== "oidc" || status.authenticated || !status.oidc_auto_redirect || returnedFromOidc) return;
    window.location.replace("/auth/oidc/start");
  }, [status, returnedFromOidc]);

  const signIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      if (!response.ok) throw new Error(t("Invalid username or password."));
      window.location.replace("/");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t("Sign-in failed."));
      setBusy(false);
    }
  };

  if (!status) {
    return (
      <PageState
        title={serviceError ? t("Authentication unavailable") : t("Loading authentication")}
        detail={serviceError || error || t("Checking your session…")}
      />
    );
  }
  if (!status.enabled || status.authenticated) {
    return (
      <Dashboard
        showLogout={status.enabled && status.mode !== "none"}
        initialTheme={status.theme}
        initialPalette={status.palette}
        onAuthModeChanged={(next) => setStatus((previous) => previous ? { ...previous, ...next } : previous)}
      />
    );
  }

  return (
    <main className="grid min-h-screen place-items-center bg-background px-4 py-10 text-foreground">
      <div className="w-full max-w-sm">
        <Card className="p-6">
          <div className="mb-6 flex items-center justify-center gap-2 text-xl font-bold tracking-tight">
            <span className="rounded-lg bg-accent p-2 text-primary">
              <Sprout className="h-5 w-5" />
            </span>
            graine
          </div>
          <h1 className="text-center text-xl font-semibold">{t("Sign in")}</h1>
          <p className="mt-1 text-center text-sm text-muted-foreground">{t("Sign in to continue.")}</p>

          {error && (
            <p role="alert" className="mt-4 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}

          {status.local_enabled && (
            <form className="mt-6 grid gap-3" onSubmit={(event) => void signIn(event)}>
              <label className="grid gap-1.5 text-sm font-medium">
                {t("Username")}
                <input
                  autoComplete="username"
                  className="h-10 rounded-md border bg-background px-3 text-sm font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  required
                />
              </label>
              <label className="grid gap-1.5 text-sm font-medium">
                {t("Password")}
                <input
                  type="password"
                  autoComplete="current-password"
                  className="h-10 rounded-md border bg-background px-3 text-sm font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                />
              </label>
              <Button type="submit" className="w-full" disabled={busy}>
                {busy ? t("Signing in…") : t("Sign in")}
              </Button>
            </form>
          )}

          {status.local_enabled && status.oidc_enabled && (
            <div className="my-5 flex items-center gap-3 text-xs text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              {t("or")}
              <span className="h-px flex-1 bg-border" />
            </div>
          )}

          {status.oidc_enabled && (
            <a
              className="flex h-10 w-full items-center justify-center rounded-md border bg-background px-4 text-sm font-medium transition-colors hover:bg-accent"
              href="/auth/oidc/start"
            >
              {t("Continue with OIDC")}
            </a>
          )}
        </Card>
      </div>
    </main>
  );
}

export default function App() {
  return (
    <MaterialThemeProvider>
      <AuthGate />
    </MaterialThemeProvider>
  );
}
