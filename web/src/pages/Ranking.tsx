import { Hint } from "@/components/ui/tooltip";
import { decimal } from "@/lib/format";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { formatBytes } from "@/lib/format";
import { countLabel, translate, useLanguage } from "@/lib/i18n";
import type { DashboardCluster } from "@/types";
import { ChevronDown, Clock3, Search } from "lucide-react";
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
                  <SortableHead label="#" field="rank" sort={sort} onSort={sortBy} className="w-12" />
                  <SortableHead
                    label={t("Cluster / torrents")}
                    field="name"
                    sort={sort}
                    onSort={sortBy}
                    className="min-w-[240px]"
                  />
                  <SortableHead label={t("Category")} field="category" sort={sort} onSort={sortBy} />
                  <SortableHead
                    label={t("Score")}
                    field="score"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
                    numeric
                  />
                  <SortableHead
                    label={t("Cost")}
                    field="cost"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
                    numeric
                  />
                  <SortableHead
                    label={t("Uploaded")}
                    field="uploaded"
                    sort={sort}
                    onSort={sortBy}
                    initialDirection="desc"
                    numeric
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
                  return (
                    <Fragment key={key}>
                      <TableRow
                        className={`h-[60px] ${expandable ? "cursor-pointer" : "hover:bg-transparent"}`}
                        data-ranking-cluster
                        onClick={expandable ? () => setExpandedCluster(expanded ? null : key) : undefined}
                      >
                        <TableCell className="font-mono text-xs text-muted-foreground">
                          {String(displayRanks.get(cluster.rank) ?? index + 1).padStart(2, "0")}
                        </TableCell>
                        <TableCell>
                          {expandable ? (
                            <button
                              type="button"
                              className="flex max-w-[390px] min-w-0 items-center gap-2 text-left focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                                className="min-w-0 truncate font-medium"
                                title={cluster.torrent_names.join("\n")}
                              >
                                {cluster.name}
                              </span>
                            </button>
                          ) : (
                            <div className="max-w-[390px] truncate font-medium" title={cluster.name}>
                              {cluster.name}
                            </div>
                          )}
                          <div
                            className={`mt-1 flex max-w-[390px] items-center gap-2 text-xs text-muted-foreground ${expandable ? "pl-6" : ""}`}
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
                        <TableCell className="text-sm text-muted-foreground">
                          {displayCategory(cluster.category)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right font-mono font-medium tabular-nums text-foreground">
                          {cluster.score === null
                            ? Number(cluster.cost_bytes) === 0
                              ? "∞"
                              : "—"
                            : decimal(Number(cluster.score), 2)}
                        </TableCell>
                        <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                          {formatBytes(cluster.cost_bytes)}
                        </TableCell>
                        <TableCell className="text-right font-mono tabular-nums text-muted-foreground">
                          {formatBytes(cluster.uploaded_bytes)}
                        </TableCell>
                      </TableRow>
                      {expandable && expanded && (
                        <TableRow className="bg-muted/70 hover:bg-muted/70" data-ranking-details>
                          <TableCell
                            colSpan={6}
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

function ClusterDetails({ cluster }: { cluster: DashboardCluster }) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  // Keep one visible entry per logical tracker. Multiple torrents can legitimately
  // belong to the same tracker; their uploaded values are combined, not dropped.
  const byTracker = new Map<
    string,
    {
      tracker: string;
      name: string;
      count: number;
      crossSeeds: number;
      uploadedBytes: number;
    }
  >();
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
                <div className="truncate text-sm font-medium" title={group.name}>
                  {group.name}
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  <TrackerLabel name={group.tracker} members={cluster.members ?? []} />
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

function scoreForSort(cluster: DashboardCluster): number {
  if (cluster.score !== null) return cluster.score;
  return cluster.cost_bytes === 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
}
