import { Hint } from "@/components/ui/tooltip";
import { decimal, formatBytes, formatShortDate } from "@/lib/format";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { countLabel, translate, useLanguage } from "@/lib/i18n";
import type { DashboardCluster } from "@/types";
import { ChevronDown, Clock3, Gift, Search } from "lucide-react";
import { Fragment, useContext, useMemo, useState } from "react";

import { EmptyState } from "@/components/EmptyState";
import {
  RankingSortKey,
  SortDirection,
  SortState,
  SortableHead,
  compareNumeric,
  nextSort,
} from "@/components/sorting";
import { TrackerContext, TrackerLabel, displayCategory, isPublic } from "@/components/trackers";
export function RankingPage({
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
  const displayRanks = useMemo(
    () =>
      new Map(
        [...rows]
          .sort((a, b) => compareNumeric(scoreForSort(b), scoreForSort(a)) || a.rank - b.rank)
          .map((cluster, index): [number, number] => [cluster.rank, index + 1]),
      ),
    [rows],
  );
  const [sort, setSort] = useState<SortState<RankingSortKey>>({ key: "score", direction: "desc" });
  const scorePercentiles = useMemo(() => {
    const counts = new Map<number, number>();
    for (const cluster of rows) {
      if (cluster.score !== null && Number.isFinite(cluster.score)) {
        counts.set(cluster.score, (counts.get(cluster.score) ?? 0) + 1);
      }
    }
    const scores = [...counts].sort(([a], [b]) => compareNumeric(a, b));
    const total = scores.reduce((sum, [, count]) => sum + count, 0);
    let before = 0;
    return new Map(
      scores.map(([score, count]): [number, number] => {
        const percentile = total <= 1 ? 0.5 : (before + (count - 1) / 2) / (total - 1);
        before += count;
        return [score, percentile];
      }),
    );
  }, [rows]);
  const sortBy = (key: RankingSortKey, direction: SortDirection) => {
    setSort((previous) => nextSort(previous, key, direction));
    setExpandedCluster(null);
  };
  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matching = rows
      .filter(
        (cluster) => !hidePublic || !cluster.tracker_hosts.length || !cluster.tracker_hosts.every(isPublic),
      )
      .filter((cluster) =>
        [cluster.name, cluster.category, cluster.tracker_hosts.join(" "), cluster.torrent_names.join(" ")]
          .join(" ")
          .toLowerCase()
          .includes(query),
      );
    return matching.sort((a, b) => {
      let result: number;
      switch (sort.key) {
        case "rank":
          result = compareNumeric(displayRanks.get(a.rank) ?? a.rank, displayRanks.get(b.rank) ?? b.rank);
          break;
        case "name":
          result = a.name.localeCompare(b.name, language);
          break;
        case "category":
          result = displayCategory(a.category).localeCompare(displayCategory(b.category), language);
          break;
        case "added":
          result = compareNumeric(clusterAddedOn(a) ?? 0, clusterAddedOn(b) ?? 0);
          break;
        case "score":
          result = compareNumeric(scoreForSort(a), scoreForSort(b));
          break;
        case "cost":
          result = compareNumeric(a.cost_bytes, b.cost_bytes);
          break;
        case "uploaded":
          result = compareNumeric(a.uploaded_bytes, b.uploaded_bytes);
          break;
      }
      return (sort.direction === "asc" ? result : -result) || a.rank - b.rank;
    });
  }, [rows, search, sort, language, displayRanks, hidePublic]);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="inline-block text-lg font-semibold tracking-tight">{t("Ranking")}</h2>
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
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
            <Table
              key={`ranking-${sort.key}-${sort.direction}`}
              containerClassName="rounded-lg"
              visibleRows={10.5}
            >
              <TableHeader className="sticky top-0 z-10 bg-card">
                <TableRow>
                  <SortableHead label="#" field="rank" sort={sort} onSort={sortBy} className="w-[1%] whitespace-nowrap" />
                  <SortableHead
                    label={t("Cluster / torrents")}
                    field="name"
                    sort={sort}
                    onSort={sortBy}
                    className="w-full max-w-px px-3"
                  />
                  <SortableHead label={t("Category")} field="category" sort={sort} onSort={sortBy} className="whitespace-nowrap px-3" />
                  <SortableHead
                    label={t("Added")}
                    field="added"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
                    className="whitespace-nowrap px-3"
                  />
                  <SortableHead
                    label={t("Score")}
                    field="score"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
                    numeric
                    className="whitespace-nowrap px-3"
                  />
                  <SortableHead
                    label={t("Disk cost")}
                    field="cost"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
                    numeric
                    className="whitespace-nowrap px-3"
                  />
                  <SortableHead
                    label={t("Uploaded")}
                    field="uploaded"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
                    numeric
                    className="whitespace-nowrap px-3"
                  />
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRows.map((cluster, index) => {
                  const key = `${cluster.rank}-${cluster.name}`;
                  const expanded = expandedCluster === key;
                  const inGrace = cluster.status === "GRACE";
                  const graceSeconds = cluster.grace_remaining_seconds;
                  const graceDays = graceSeconds !== undefined && graceSeconds >= 86400;
                  const graceCount =
                    graceSeconds === undefined ? null : Math.ceil(graceSeconds / (graceDays ? 86400 : 3600));
                  const graceTooltip =
                    graceCount === null
                      ? t("Protected by grace period")
                      : `${t("Protected by grace period")} · ${countLabel(language, graceCount, graceDays ? "day" : "hour", graceDays ? "days" : "hours")} ${t(language === "fr" && graceCount === 1 ? "remaining singular" : "remaining")}`;
                  const expandable = cluster.torrent_count > 1;
                  const freeleechPercentages = [
                    ...new Set(
                      (cluster.members ?? [])
                        .map((member) => member.freeleech_percent)
                        .filter((percent): percent is number => typeof percent === "number" && percent > 0),
                    ),
                  ].sort((a, b) => a - b);
                  const freeleechPercent = freeleechPercentages.length === 1
                    ? freeleechPercentages[0]
                    : null;
                  const scorePercentile =
                    cluster.score === null
                      ? Number(cluster.cost_bytes) === 0 ? 1 : undefined
                      : scorePercentiles.get(cluster.score);
                  return (
                    <Fragment key={key}>
                      <TableRow
                        className={`h-[60px] ${expandable ? "cursor-pointer" : "hover:bg-transparent"}`}
                        data-ranking-cluster
                        onClick={expandable ? () => setExpandedCluster(expanded ? null : key) : undefined}
                      >
                        <TableCell className="w-[1%] whitespace-nowrap font-mono text-xs text-muted-foreground">
                          {String(displayRanks.get(cluster.rank) ?? index + 1).padStart(2, "0")}
                        </TableCell>
                        <TableCell className="w-full max-w-px px-3">
                          {expandable ? (
                            <button
                              type="button"
                              className="flex w-full min-w-0 items-center gap-2 text-left focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              aria-expanded={expanded}
                              aria-controls={`cluster-details-${cluster.rank}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setExpandedCluster(expanded ? null : key);
                              }}
                            >
                              <ChevronDown
                                className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "" : "-rotate-90"}`}
                              />
                              <span
                                className="min-w-0 flex-1 truncate font-medium"
                                title={cluster.torrent_names.join("\n")}
                              >
                                {cluster.name}
                              </span>
                              {freeleechPercentages.length > 0 && (
                                <FreeleechBadge percent={freeleechPercent} compact />
                              )}
                            </button>
                          ) : (
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="min-w-0 flex-1 truncate font-medium" title={cluster.name}>
                                {cluster.name}
                              </span>
                              {freeleechPercentages.length > 0 && (
                                <FreeleechBadge percent={freeleechPercent} compact />
                              )}
                            </div>
                          )}
                          <div
                            className={`mt-1 flex max-w-[360px] items-center gap-2 text-xs text-muted-foreground ${expandable ? "pl-6" : ""}`}
                          >
                            <span className="flex min-w-0 flex-wrap gap-x-2 gap-y-1">
                              {cluster.tracker_hosts
                                .filter((name) => !hidePublic || !isPublic(name))
                                .map((name) => (
                                  <TrackerLabel key={name} name={name} members={cluster.members ?? []} />
                                ))}
                            </span>
                            {inGrace && (
                              <Hint label={graceTooltip}>
                                <span
                                  tabIndex={0}
                                  className="inline-flex shrink-0 items-center gap-1 text-primary"
                                  aria-label={graceTooltip}
                                >
                                  <Clock3 className="h-3.5 w-3.5" />
                                  {graceCount !== null && (
                                    <>
                                      {graceCount}
                                      {graceDays ? (language === "fr" ? "j" : "d") : "h"}
                                    </>
                                  )}
                                </span>
                              </Hint>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-3 text-sm text-muted-foreground">
                          {displayCategory(cluster.category)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-3 text-sm text-muted-foreground tabular-nums">
                          {formatShortDate(clusterAddedOn(cluster), language)}
                        </TableCell>
                        <TableCell
                          className="whitespace-nowrap px-3 text-right font-mono font-medium tabular-nums"
                          style={
                            scorePercentile === undefined
                              ? undefined
                              : {
                                  color: `color-mix(in hsl, var(--destructive) ${(1 - scorePercentile) * 100}%, var(--primary) ${scorePercentile * 100}%)`,
                                }
                          }
                        >
                          {cluster.score === null
                            ? Number(cluster.cost_bytes) === 0
                              ? "∞"
                              : "—"
                            : decimal(Number(cluster.score), 2)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-muted-foreground">
                          {formatBytes(cluster.cost_bytes)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-3 text-right font-mono tabular-nums text-muted-foreground">
                          {formatBytes(cluster.uploaded_bytes)}
                        </TableCell>
                      </TableRow>
                      {expandable && expanded && (
                        <TableRow className="bg-muted/70 hover:bg-muted/70" data-ranking-details>
                          <TableCell
                            colSpan={7}
                            className="pl-8 pr-8 py-1"
                            id={`cluster-details-${cluster.rank}`}
                          >
                            <ClusterDetails cluster={cluster} />
                          </TableCell>
                        </TableRow>
                      )}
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

function clusterAddedOn(cluster: DashboardCluster): number | null {
  const dates = (cluster.members ?? [])
    .map((member) => member.added_on)
    .filter((timestamp): timestamp is number => typeof timestamp === "number" && timestamp > 0);
  return dates.length ? Math.min(...dates) : null;
}

function ClusterDetails({ cluster }: { cluster: DashboardCluster }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const { hidePublic } = useContext(TrackerContext);
  const members = (cluster.members ?? []).filter(
    (member) => !hidePublic || !isPublic(member.tracker),
  );

  return (
    <div className="divide-y divide-border/60">
      {members.length ? (
        members.map((member, index) => (
          <div
            key={member.hash ?? `${member.tracker}-${index}`}
            className="flex min-w-0 items-start justify-between gap-4 py-1.5"
          >
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <div className="min-w-0 truncate text-sm font-medium leading-5" title={member.name}>
                  {member.name}
                </div>
                {member.freeleech_percent != null && member.freeleech_percent > 0 && (
                  <FreeleechBadge percent={member.freeleech_percent} />
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                <TrackerLabel name={member.tracker} members={cluster.members ?? []} />
                {member.is_cross_seed && <span>{t("Cross-seed")}</span>}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="whitespace-nowrap font-mono text-sm tabular-nums text-foreground">
                {formatBytes(member.uploaded_bytes)}
              </div>
              <time className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                {t("Added on")} {formatShortDate(member.added_on, language)}
              </time>
            </div>
          </div>
        ))
      ) : (
        <div className="space-y-1 py-1.5 text-sm text-muted-foreground">
          <div className="flex flex-wrap gap-x-2">
            {cluster.tracker_hosts
              .filter((name) => !hidePublic || !isPublic(name))
              .map((name) => (
                <TrackerLabel key={name} name={name} members={cluster.members ?? []} />
              ))}
          </div>
          <div>{countLabel(language, cluster.torrent_count, "torrent", "torrents")}</div>
        </div>
      )}
    </div>
  );
}

function FreeleechBadge({ percent, compact = false }: { percent: number | null; compact?: boolean }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const label = percent === null
    ? t("Freeleech in this group")
    : compact
      ? `${t("Freeleech in this group")} ${percent}%`
      : `${t("Freeleech")} ${percent}%`;

  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium leading-none text-primary"
      title={label}
      aria-label={label}
    >
      <Gift className="h-3 w-3" aria-hidden="true" />
      {compact ? (percent === null ? "FL" : `FL ${percent}%`) : label}
    </span>
  );
}

function scoreForSort(cluster: DashboardCluster): number {
  if (cluster.score !== null) return cluster.score;
  return cluster.cost_bytes === 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
}
