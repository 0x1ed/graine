import { Hint } from "@/components/ui/tooltip";
import { decimal, formatActivityDate, formatBytes } from "@/lib/format";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { countLabel, translate, useLanguage } from "@/lib/i18n";
import type { DashboardCluster } from "@/types";
import { ChevronDown, Gift, Hourglass, Search } from "lucide-react";
import { Fragment, useContext, useMemo, useState } from "react";

import { EmptyState } from "@/components/EmptyState";
import { Filter } from "@/components/Filter";
import {
  RankingSortKey,
  SortDirection,
  SortState,
  SortableHead,
  compareNumeric,
  nextSort,
} from "@/components/sorting";
import { CrossSeedIndicator, TrackerContext, TrackerLabel, displayCategory, isPublic } from "@/components/trackers";

type StateFilter = "all" | "grace" | "good" | "zero-cost";

const STATE_FILTER_OPTIONS: [StateFilter, string][] = [
  ["all", "All"],
  ["grace", "Grace"],
  ["good", "Good"],
  ["zero-cost", "Zero cost"],
];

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

  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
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
  const [sort, setSort] = useState<SortState<RankingSortKey> | null>(null);
  const effectiveSort = sort ?? { key: "score", direction: "desc" as const };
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
    setSort((previous) => nextSort(previous, key, direction, "score"));
    setExpandedCluster(null);
  };
  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matching = rows
      .filter(
        (cluster) => !hidePublic || !cluster.tracker_hosts.length || !cluster.tracker_hosts.every(isPublic),
      )
      .filter((cluster) => {
        if (stateFilter === "grace") return cluster.status === "GRACE";
        if (stateFilter === "good") return cluster.status === "GOOD";
        if (stateFilter === "zero-cost") return cluster.status === "FREE";
        return true;
      })
      .filter((cluster) =>
        [cluster.name, cluster.category, cluster.tracker_hosts.join(" "), cluster.torrent_names.join(" ")]
          .join(" ")
          .toLowerCase()
          .includes(query),
      );
    return matching.sort((a, b) => {
      let result: number;
      switch (effectiveSort.key) {
        case "rank":
          result = compareNumeric(displayRanks.get(a.rank) ?? a.rank, displayRanks.get(b.rank) ?? b.rank);
          break;
        case "name":
          result = a.name.localeCompare(b.name, language);
          break;
        case "category":
          result = displayCategory(a.category).localeCompare(displayCategory(b.category), language);
          break;
        case "activity":
          result = compareNumeric(clusterLastActivity(a, hidePublic) ?? 0, clusterLastActivity(b, hidePublic) ?? 0);
          break;
        case "added":
          result = compareNumeric(clusterAddedDate(a) ?? 0, clusterAddedDate(b) ?? 0);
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
      return (effectiveSort.direction === "asc" ? result : -result) || a.rank - b.rank;
    });
  }, [rows, search, stateFilter, effectiveSort.key, effectiveSort.direction, language, displayRanks, hidePublic]);

  const totalTorrentCount = useMemo(
    () =>
      rows
        .filter((cluster) => !hidePublic || !cluster.tracker_hosts.length || !cluster.tracker_hosts.every(isPublic))
        .reduce((total, cluster) => total + cluster.torrent_count, 0),
    [rows, hidePublic],
  );
  const shownTorrentCount = filteredRows.reduce(
    (total, cluster) => total + cluster.torrent_count,
    0,
  );
  const totalClusterCount = useMemo(
    () =>
      rows.filter(
        (cluster) => !hidePublic || !cluster.tracker_hosts.length || !cluster.tracker_hosts.every(isPublic),
      ).length,
    [rows, hidePublic],
  );

  return (
    <section className="space-y-3">
      <div className="space-y-3">
        <h2 className="inline-block text-lg font-semibold tracking-tight">{t("Ranking")}</h2>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Filter
            label={t("State")}
            value={stateFilter}
            onChange={setStateFilter}
            options={STATE_FILTER_OPTIONS.map(([value, label]) => [value, t(label)])}
          />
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
      </div>

      <Card className="overflow-hidden">
        {filteredRows.length === 0 ? (
          <EmptyState message={t("No matching clusters.")} />
        ) : (
          <div>
            <Table
              key={`ranking-${effectiveSort.key}-${effectiveSort.direction}`}
              containerClassName="rounded-[9px]"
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
                    label={t("Last active")}
                    field="activity"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
                    className="whitespace-nowrap px-3"
                  />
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
                    defaultSort
                    className="whitespace-nowrap px-3"
                  />
                  <SortableHead
                    label={t("Disk cost")}
                    field="cost"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
                    className="whitespace-nowrap px-3"
                  />
                  <SortableHead
                    label={t("Uploaded")}
                    field="uploaded"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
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
                  const freeleechPercent = Math.max(
                    0,
                    ...(cluster.members ?? []).map((m) => m.freeleech_percent ?? 0),
                  );
                  const freeleechTooltip = freeleechPercent
                    ? `${t("Freeleech")} ${freeleechPercent}%`
                    : "";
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
                            </button>
                          ) : (
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="min-w-0 flex-1 truncate font-medium" title={cluster.name}>
                                {cluster.name}
                              </span>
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
                                  className="inline-flex shrink-0 items-center gap-1 text-muted-foreground"
                                  aria-label={graceTooltip}
                                >
                                  <Hourglass className="h-3.5 w-3.5" />
                                  {graceCount !== null && (
                                    <>
                                      {graceCount}
                                      {graceDays ? (language === "fr" ? "j" : "d") : "h"}
                                    </>
                                  )}
                                </span>
                              </Hint>
                            )}
                            {freeleechPercent > 0 && (
                              <Hint label={freeleechTooltip}>
                                <span
                                  tabIndex={0}
                                  className="inline-flex shrink-0 items-center gap-1 text-muted-foreground"
                                  aria-label={freeleechTooltip}
                                >
                                  <Gift className="h-3.5 w-3.5" />
                                  {freeleechPercent}%
                                </span>
                              </Hint>
                            )}
                            {!expandable && cluster.cross_seed_count > 0 && <CrossSeedIndicator />}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-3 text-left text-sm text-muted-foreground">
                          {displayCategory(cluster.category)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-3 text-left text-sm text-muted-foreground tabular-nums">
                          {formatActivityDate(clusterLastActivity(cluster, hidePublic), language)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-3 text-left text-sm text-muted-foreground tabular-nums">
                          {formatActivityDate(clusterAddedDate(cluster), language)}
                        </TableCell>
                        <TableCell
                          className="whitespace-nowrap px-3 text-left font-mono font-medium tabular-nums"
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
                        <TableCell className="whitespace-nowrap px-3 text-left font-mono tabular-nums text-muted-foreground">
                          {formatBytes(cluster.cost_bytes)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap px-3 text-left font-mono tabular-nums text-muted-foreground">
                          {formatBytes(cluster.uploaded_bytes)}
                        </TableCell>
                      </TableRow>
                      {expandable && expanded && (
                        <TableRow className="bg-muted/50 hover:bg-muted/50" data-ranking-details>
                          <TableCell
                            colSpan={8}
                            className="pl-8 pr-8"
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
        <div className="grid grid-cols-2 divide-x divide-border/60 border-t bg-muted/20" aria-live="polite">
          <div className="flex items-baseline justify-center gap-2 px-3 py-2.5">
            <span className="whitespace-nowrap text-sm font-medium tabular-nums text-foreground">
              {new Intl.NumberFormat(language).format(shownTorrentCount)} / {new Intl.NumberFormat(language).format(totalTorrentCount)}
            </span>
            <span className="text-xs text-muted-foreground">{t("torrents")}</span>
          </div>
          <div className="flex items-baseline justify-center gap-2 px-3 py-2.5">
            <span className="whitespace-nowrap text-sm font-medium tabular-nums text-foreground">
              {new Intl.NumberFormat(language).format(filteredRows.length)} / {new Intl.NumberFormat(language).format(totalClusterCount)}
            </span>
            <span className="text-xs text-muted-foreground">{t("Clusters")}</span>
          </div>
        </div>
      </Card>
    </section>
  );
}

function clusterLastActivity(cluster: DashboardCluster, hidePublic: boolean): number | null {
  const dates = (cluster.members ?? [])
    .filter((member) => !hidePublic || !isPublic(member.tracker))
    .map((member) => member.last_activity)
    .filter((timestamp): timestamp is number => typeof timestamp === "number" && timestamp > 0);
  return dates.length ? Math.max(...dates) : null;
}

function clusterAddedDate(cluster: DashboardCluster): number | null {
  const dates = (cluster.members ?? [])
    .map((member) => member.added_on)
    .filter((timestamp): timestamp is number => typeof timestamp === "number" && timestamp > 0);
  return dates.length ? Math.min(...dates) : null;
}

function ClusterDetails({ cluster }: { cluster: DashboardCluster }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const { hidePublic } = useContext(TrackerContext);
  const allMembers = cluster.members ?? [];
  const members = allMembers.filter((member) => !hidePublic || !isPublic(member.tracker));
  const scoreShares = useMemo(() => {
    const now = Math.floor(Date.now() / 1000);
    const weighted = allMembers.map((member) => {
      if (!member.last_activity) return null;
      const inactiveDays = Math.max(0, now - member.last_activity) / 86_400;
      return member.uploaded_bytes / (1 + inactiveDays / 30);
    });
    const total = weighted.reduce<number>((sum, value) => sum + (value ?? 0), 0);
    return new Map(
      allMembers.map((member, index) => [
        member,
        weighted[index] === null || total <= 0 ? null : (weighted[index]! / total) * 100,
      ] as const),
    );
  }, [allMembers]);

  return members.length ? (
    <div className="overflow-x-auto">
      <table className="cluster-details-table w-full min-w-[640px] table-fixed border-collapse">
        <colgroup>
          <col />
          <col style={{ width: "104px" }} />
          <col style={{ width: "104px" }} />
          <col style={{ width: "92px" }} />
          <col style={{ width: "124px" }} />
        </colgroup>
        <thead>
          <tr className="border-b border-border/60 text-xs text-muted-foreground">
            <th>{t("Torrent")}</th>
            <th className="text-left">{t("Last active")}</th>
            <th className="text-left">{t("Added")}</th>
            <th className="text-left">{t("Uploaded")}</th>
            <th className="text-left">{t("Score share")}</th>
          </tr>
        </thead>
        <tbody>
          {members.map((member, index) => {
            const scoreShare = scoreShares.get(member);
            return (
              <tr
                key={member.hash ?? `${member.tracker}-${index}`}
                className="border-b border-border/50 last:border-0"
              >
                <td className="px-3 py-2">
                  <div className="min-w-0">
                    <div className="torrent-name truncate" title={member.name}>
                      {member.name}
                    </div>
                    <div className="torrent-meta mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
                      <TrackerLabel name={member.tracker} members={allMembers} />
                      {member.is_cross_seed && <CrossSeedIndicator />}
                      {member.freeleech_percent != null && member.freeleech_percent > 0 && (
                        <Hint label={`${t("Freeleech")} ${member.freeleech_percent}%`}>
                          <span
                            tabIndex={0}
                            className="inline-flex shrink-0 items-center gap-1"
                            aria-label={`${t("Freeleech")} ${member.freeleech_percent}%`}
                          >
                            <Gift className="h-3.5 w-3.5" />
                            {member.freeleech_percent}%
                          </span>
                        </Hint>
                      )}
                    </div>
                  </div>
                </td>
                <td className="metric whitespace-nowrap text-left tabular-nums text-muted-foreground">
                  {formatActivityDate(member.last_activity, language)}
                </td>
                <td className="metric whitespace-nowrap text-left tabular-nums text-muted-foreground">
                  {formatActivityDate(member.added_on, language)}
                </td>
                <td className="metric whitespace-nowrap text-left font-mono tabular-nums">
                  {formatBytes(member.uploaded_bytes)}
                </td>
                <td className="metric whitespace-nowrap text-left font-mono tabular-nums text-muted-foreground">
                  {scoreShare == null ? (
                    "—"
                  ) : (
                    <div
                      className="score-share"
                      role="meter"
                      aria-label={t("Score share")}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.min(100, Math.max(0, scoreShare))}
                      aria-valuetext={`${decimal(scoreShare, 1)}%`}
                      title={`${decimal(scoreShare, 1)}%`}
                    >
                      <span className="score-share-track" aria-hidden="true">
                        <span className="score-share-fill" style={{ width: `${Math.min(100, Math.max(0, scoreShare))}%` }} />
                      </span>
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  ) : (
    <div className="space-y-1 py-1.5 text-sm text-muted-foreground">
      <div className="flex flex-wrap gap-x-2">
        {cluster.tracker_hosts
          .filter((name) => !hidePublic || !isPublic(name))
          .map((name) => (
            <TrackerLabel key={name} name={name} members={allMembers} />
          ))}
      </div>
      <div>{countLabel(language, cluster.torrent_count, "torrent", "torrents")}</div>
    </div>
  );
}

function scoreForSort(cluster: DashboardCluster): number {
  if (cluster.score !== null) return cluster.score;
  return cluster.cost_bytes === 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
}
