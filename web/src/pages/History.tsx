import { decimal } from "@/lib/format";
import { Filter } from "@/components/Filter";
import { Input } from "@/components/ui/input";
import { formatBytes, formatDate, formatNetBytes } from "@/lib/format";
import { translate, useLanguage } from "@/lib/i18n";
import type { ManagementRun } from "@/types";
import { ChevronDown, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { EmptyState } from "@/components/EmptyState";
import { TrackerLabel, displayCategory } from "@/components/trackers";
const RUNS_PAGE_SIZE = 30;
type HistoryFilter = "activity" | "all";

function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) return "—";
  if (milliseconds < 1000) return `${milliseconds} ms`;
  const seconds = Math.round(milliseconds / 100) / 10;
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
}

export function ExecutionHistoryPage({
  refreshKey,
  showAll,
  setShowAll,
}: {
  refreshKey: number;
  showAll: boolean;
  setShowAll: (value: boolean) => void;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const [runs, setRuns] = useState<ManagementRun[]>([]);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const filter: HistoryFilter = showAll ? "all" : "activity";
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const historyListRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef(false);
  useEffect(() => {
    const timeout = window.setTimeout(() => setQuery(search.trim()), 250);
    return () => window.clearTimeout(timeout);
  }, [search]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadingMore(false);
    loadingMoreRef.current = false;
    setRuns([]);
    setHasMore(false);
    setError(null);
    const load = async () => {
      try {
        const params = new URLSearchParams({ limit: String(RUNS_PAGE_SIZE), filter });
        if (query) params.set("search", query);
        const response = await fetch(`/api/runs?${params}`, {
          cache: "no-store",
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as ManagementRun[];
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
    return () => {
      active = false;
    };
  }, [refreshKey, filter, query]);

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || !hasMore || !runs.length) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setError(null);
    try {
      const before = runs[runs.length - 1].id;
      const params = new URLSearchParams({
        limit: String(RUNS_PAGE_SIZE),
        before: String(before),
        filter,
      });
      if (query) params.set("search", query);
      const response = await fetch(`/api/runs?${params}`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as ManagementRun[];
      setRuns((previous) => [
        ...previous,
        ...data.filter((item) => !previous.some((old) => old.id === item.id)),
      ]);
      setHasMore(data.length === RUNS_PAGE_SIZE);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [filter, hasMore, query, runs]);

  useEffect(() => {
    const root = historyListRef.current;
    const target = loadMoreRef.current;
    if (!root || !target || !hasMore || loading || loadingMore) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void loadMore();
      },
      { root, rootMargin: "160px 0px" },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loadMore, loading, loadingMore]);

  return (
    <section className="history-view flex h-full min-h-0 flex-col gap-3">
      <div className="filter-bar shrink-0">
        <div className="w-full justify-between">
          <Filter
            label={t("Runs")}
            value={filter}
            onChange={(v) => setShowAll(v === "all")}
            options={[
              ["activity", t("Errors and deletions")],
              ["all", t("All")],
            ]}
          />
          <div className="relative ml-auto">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("Search deleted torrents…")}
              aria-label={t("Search history")}
              className="h-9 w-[min(320px,80vw)] rounded-md border border-input bg-background pl-9 pr-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {t("Could not load execution history.")} {error}
        </p>
      )}
      {loading && runs.length === 0 ? (
        <div className="history-empty"><EmptyState message={t("Loading executions…")} /></div>
      ) : runs.length === 0 ? (
        <div className="history-empty">
          <EmptyState
            message={t(query ? "No matching torrents in history." : filter === "all" ? "No executions recorded yet." : "No matching executions.")}
          />
        </div>
      ) : (
        <>
          <div
            ref={historyListRef}
            className="history-list min-h-0 flex-1 overflow-y-auto divide-y divide-border border-y border-border"
          >
            {runs.map((run) => (
              <ExecutionItem key={run.id} run={run} search={query} />
            ))}
            {hasMore && (
              <div
                ref={loadMoreRef}
                className="flex min-h-8 justify-center py-2 text-xs text-muted-foreground"
                aria-live="polite"
              >
                {loadingMore ? t("Loading executions…") : null}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function ExecutionItem({ run, search }: { run: ManagementRun; search: string }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const isArchive = run.trigger === "archive" || run.status === "historical";
  const isPreview = run.mode === "dry" || run.mode === "fixture";
  const batch = run.deletion_batch;
  // One row per inode-linked cluster: a cross-seed never creates a duplicate row.
  const groups = batch?.clusters ?? [];
  const searchTerm = search.toLowerCase();
  const visibleGroups = searchTerm
    ? groups.filter((cluster) =>
        [cluster.name, cluster.category, ...cluster.tracker_hosts, ...cluster.torrent_names]
          .some((value) => value.toLowerCase().includes(searchTerm)),
      )
    : groups;
  const scoreValues = [...new Set(visibleGroups.flatMap((cluster) =>
    cluster.score !== null && Number.isFinite(cluster.score) ? [cluster.score] : [],
  ))].sort((a, b) => a - b);
  const scorePercentile = (score: number) => {
    const index = scoreValues.indexOf(score);
    return scoreValues.length <= 1 ? 1 : index / (scoreValues.length - 1);
  };
  const recordedTorrentCount = groups.reduce(
    (total, cluster) => total + (cluster.torrent_names.length || 1),
    0,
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
    scheduled: "Automatic",
    manual: "Manual",
    once: "Command line",
  };
  const statusLabel = statusLabels[run.status];
  const statusColor =
    run.status === "ok"
      ? "text-primary"
      : run.status === "error" || run.status === "interrupted"
        ? "text-destructive"
        : run.status === "over_limit"
          ? "text-amber-600 dark:text-amber-400"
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
          <time
            className="shrink-0 whitespace-nowrap font-medium tabular-nums text-muted-foreground"
            dateTime={new Date(run.started_at * 1000).toISOString()}
          >
            {formatDate(run.started_at, language)}
          </time>
          {isArchive ? (
            <span className="text-muted-foreground">{t("Archived")}</span>
          ) : (
            <>
              {statusLabel && <span className={`font-semibold ${statusColor}`}>{t(statusLabel)}</span>}
              <span className="text-muted-foreground">
                {t(triggerLabels[run.trigger as keyof typeof triggerLabels])}
              </span>
              {isPreview && <span className="text-muted-foreground">· {t("Dry run")}</span>}
            </>
          )}
        </div>
        {run.duration_ms !== null && (
          <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
            {formatDuration(run.duration_ms)}
          </span>
        )}
      </div>
      <div className="mt-1.5 flex min-w-0 items-center justify-between gap-3 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-foreground">
            {isArchive && !groups.length ? (
              <span className="text-muted-foreground">{t("No recorded deletions")}</span>
            ) : (
              <>
                <strong className="font-semibold">{count}</strong> <span>{countLabel}</span>
              </>
            )}
          </span>
          {!isPreview && removedData !== null && removed > 0 && (
            <span className="inline-flex items-center gap-2 whitespace-nowrap text-muted-foreground tabular-nums">
              <span className="text-muted-foreground/60">·</span>
              <span>{formatBytes(removedData)}</span>
              <span>{t("of data removed")}</span>
            </span>
          )}
        </div>
        {expandable && (
          <ChevronDown
            aria-hidden="true"
            className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
          />
        )}
      </div>
    </div>
  );

  return expandable ? (
    <details open={Boolean(searchTerm)} className="group min-w-0 bg-transparent">
      <summary className="cursor-pointer list-none hover:bg-muted/30 [&::-webkit-details-marker]:hidden">
        {header}
      </summary>
      <div className="border-t border-border bg-muted/50 px-8 py-3.5">
        {run.error && <p className="py-2 text-sm text-destructive">{run.error}</p>}
        {visibleGroups.length > 0 && (
          <div className="overflow-x-auto">
            <table className="history-details-table w-full min-w-[640px] table-fixed border-collapse">
              <colgroup>
                <col />
                <col style={{ width: "104px" }} />
                <col style={{ width: "92px" }} />
                <col style={{ width: "124px" }} />
                <col style={{ width: "124px" }} />
              </colgroup>
              <thead>
                <tr>
                  <th>{t("Torrent")}</th>
                  <th className="text-left">{t("Category")}</th>
                  <th className="whitespace-nowrap text-left">{t("Final score")}</th>
                  <th className="text-left">{t("Size")}</th>
                  <th className="text-left">{t("Net upload")}</th>
                </tr>
              </thead>
              <tbody>
                {visibleGroups.map((cluster, index) => {
                  const percentile = cluster.score == null ? null : scorePercentile(cluster.score);
                  const scoreStyle = percentile == null
                    ? { color: "var(--primary)" }
                    : {
                        color: `color-mix(in hsl, var(--destructive) ${(1 - percentile) * 100}%, var(--primary) ${percentile * 100}%)`,
                      };
                  return (
                    <tr key={`${run.id}-${index}`}>
                      <td>
                        <div className="torrent-name truncate" title={cluster.torrent_names.join("\n")}>
                          {cluster.name}
                        </div>
                        <div className="torrent-meta mt-0.5 flex flex-wrap items-center gap-x-3 text-muted-foreground">
                          {cluster.tracker_hosts.map((name) => (
                            <TrackerLabel key={name} name={name} />
                          ))}
                        </div>
                      </td>
                      <td className="metric text-left text-muted-foreground">
                        {displayCategory(cluster.category)}
                      </td>
                      <td className="metric text-left font-mono tabular-nums" style={scoreStyle}>
                        {cluster.score == null ? "∞" : decimal(cluster.score, 2)}
                      </td>
                      <td className="metric text-left font-mono tabular-nums text-muted-foreground">
                        {formatBytes(cluster.estimated_reclaimed_bytes)}
                      </td>
                      <td className="metric text-left font-mono tabular-nums text-muted-foreground">
                        {cluster.net_bytes == null ? "—" : formatNetBytes(cluster.net_bytes)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  ) : (
    <div className="min-w-0 bg-transparent">{header}</div>
  );
}
