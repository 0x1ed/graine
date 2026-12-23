import { Table, TableBody, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { formatActivityDate, formatDate, formatNetBytes, netUpload } from "@/lib/format";
import { countLabel, translate, useLanguage } from "@/lib/i18n";
import type { DashboardData, PeriodKey } from "@/types";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useContext, useMemo, useState } from "react";

import { EmptyState } from "@/components/EmptyState";
import { EMPTY_PERIOD, PeriodFilter } from "@/components/period";
import {
  LeaderboardSortKey,
  SortDirection,
  SortState,
  SortableHead,
  compareNumeric,
  nextSort,
} from "@/components/sorting";
import { CrossSeedIndicator, DeletedIndicator, TrackerContext, TrackerLabel, displayCategory, isPublic } from "@/components/trackers";
export function LeaderboardPage({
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
  const [sort, setSort] = useState<SortState<LeaderboardSortKey> | null>(null);
  const effectiveSort = sort ?? { key: "net", direction: "desc" as const };
  const sortBy = (key: LeaderboardSortKey, direction: SortDirection) => {
    setSort((previous) => nextSort(previous, key, direction, "net"));
  };
  // The top 100 are always selected by net upload, irrespective of display order.
  const leaders = useMemo(() => {
    const top = selectedPeriod.torrents
      .filter((torrent) => !hidePublic || !isPublic(torrent.tracker))
      .sort(
        (a, b) =>
          compareNumeric(
            b.net_bytes ?? netUpload(b.uploaded_bytes, b.downloaded_bytes),
            a.net_bytes ?? netUpload(a.uploaded_bytes, a.downloaded_bytes),
          ) || a.hash.localeCompare(b.hash),
      )
      .slice(0, 100)
      .map((torrent, index) => ({ torrent, rank: index + 1 }));
    return top.sort((a, b) => {
      let result: number;
      switch (effectiveSort.key) {
        case "rank":
          result = a.rank - b.rank;
          break;
        case "name":
          result = a.torrent.name.localeCompare(b.torrent.name, language);
          break;
        case "category":
          result = displayCategory(a.torrent.category).localeCompare(
            displayCategory(b.torrent.category),
            language,
          );
          break;
        case "activity":
          result = compareNumeric(a.torrent.timestamp, b.torrent.timestamp);
          break;
        case "added":
          result = compareNumeric(a.torrent.added_on ?? 0, b.torrent.added_on ?? 0);
          break;
        case "net":
          result = compareNumeric(
            a.torrent.net_bytes ?? netUpload(a.torrent.uploaded_bytes, a.torrent.downloaded_bytes),
            b.torrent.net_bytes ?? netUpload(b.torrent.uploaded_bytes, b.torrent.downloaded_bytes),
          );
          break;
      }
      return (effectiveSort.direction === "asc" ? result : -result) || a.rank - b.rank;
    });
  }, [selectedPeriod.torrents, effectiveSort.key, effectiveSort.direction, language, hidePublic]);

  const availableCount = selectedPeriod.torrents.filter((torrent) => !hidePublic || !isPublic(torrent.tracker)).length;
  const changes = dashboard.rank_changes?.[leaderPeriod] || {};

  return (
    <section className="leaderboard-view flex h-full min-h-0 flex-col gap-3">
      <div className="filter-bar shrink-0">
        <div>
          <PeriodFilter value={leaderPeriod} onChange={setLeaderPeriod} />
        </div>
      </div>
      <div className="leaderboard-table-shell flex min-h-0 flex-1 flex-col overflow-hidden">
        {leaders.length === 0 ? (
          <div className="grid min-h-0 flex-1 place-items-center"><EmptyState message={t("No torrent activity recorded for this period yet.")} /></div>
        ) : (
          <Table
            key={`leaders-${leaderPeriod}-${effectiveSort.key}-${effectiveSort.direction}`}
            containerClassName="min-h-0 flex-1 overflow-auto"
          >
            <TableHeader className="sticky top-0 z-10 bg-background">
              <TableRow>
                <SortableHead
                  label="#"
                  field="rank"
                  sort={sort}
                  onSort={sortBy}
                  className="w-[1%] whitespace-nowrap"
                />
                <SortableHead
                  label={t("Torrent")}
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
                  label={t("Net upload")}
                  field="net"
                  sort={sort}
                  onSort={sortBy}
                  initialDirection="desc"
                  defaultSort
                  className="whitespace-nowrap px-3"
                />
              </TableRow>
            </TableHeader>
            <TableBody>
              {leaders.map(({ torrent, rank }) => {
                const net = torrent.net_bytes ?? netUpload(torrent.uploaded_bytes, torrent.downloaded_bytes);
                const change = changes[torrent.hash];
                return (
                  <TableRow key={torrent.hash} className="h-[60px]">
                    <TableCell className="w-[1%] whitespace-nowrap font-mono text-xs">
                      <span className="text-muted-foreground">{rank}</span>
                      {change !== undefined && change !== 0 && (
                        <span
                          className={`ml-2 inline-flex items-center gap-0.5 align-middle font-semibold ${change > 0 ? "text-primary" : "text-destructive"}`}
                          title={`${t(leaderPeriod === "all" ? "Since previous execution" : "Since first run in period")}${dashboard.rank_baselines_at?.[leaderPeriod] ? ` (${formatDate(dashboard.rank_baselines_at[leaderPeriod]!, language)})` : ""}: ${t(change > 0 ? "up" : "down")} ${countLabel(language, Math.abs(change), "position", "positions")}`}
                        >
                          {change > 0 ? (
                            <ArrowUp className="h-3 w-3" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3 w-3" aria-hidden="true" />
                          )}
                          {Math.abs(change)}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="w-full max-w-px px-3">
                      <div className="w-full min-w-0 truncate font-medium" title={torrent.name}>
                        {torrent.name}
                      </div>
                      <div className="mt-1 flex max-w-[360px] flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <TrackerLabel name={torrent.tracker} members={[torrent]} />
                        {torrent.is_deleted && <DeletedIndicator />}
                        {torrent.is_cross_seed && <CrossSeedIndicator />}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap px-3 text-left text-sm text-muted-foreground">
                      {displayCategory(torrent.category)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap px-3 text-left text-sm text-muted-foreground tabular-nums">
                      {formatActivityDate(torrent.timestamp, language)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap px-3 text-left text-sm text-muted-foreground tabular-nums">
                      {formatActivityDate(torrent.added_on, language)}
                    </TableCell>
                    <TableCell
                      className={`whitespace-nowrap px-3 text-left font-mono tabular-nums ${net >= 0 ? "text-primary" : "text-destructive"}`}
                    >
                      {formatNetBytes(net)}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <div className="shrink-0 border-t px-4 py-2 text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {t("Showing")} {new Intl.NumberFormat(language).format(leaders.length)} {t("of")} {new Intl.NumberFormat(language).format(availableCount)} {t("torrents")}
        </div>
      </div>
    </section>
  );
}
