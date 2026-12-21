import { TableHead } from "@/components/ui/table";
import { ArrowDown, ArrowDownUp, ArrowUp } from "lucide-react";

export type SortDirection = "asc" | "desc";
export type SortState<Key extends string> = { key: Key; direction: SortDirection };
export type RankingSortKey = "rank" | "name" | "category" | "activity" | "score" | "cost" | "uploaded";
export type LeaderboardSortKey = "rank" | "name" | "category" | "activity" | "net";

// Avoid subtracting infinities when comparing clusters with zero removable cost.
export function compareNumeric(a: number, b: number): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

export function nextSort<Key extends string>(
  previous: SortState<Key>,
  key: Key,
  initialDirection: SortDirection,
): SortState<Key> {
  return {
    key,
    direction: previous.key === key ? (previous.direction === "asc" ? "desc" : "asc") : initialDirection,
  };
}

export function SortableHead<Key extends string>({
  label,
  field,
  sort,
  onSort,
  initialDirection = "asc",
  numeric = false,
  className = "",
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
    <TableHead
      className={className}
      aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        className={`group flex w-full items-center gap-1.5 whitespace-nowrap text-left transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${numeric ? "justify-end" : "justify-start"} ${active ? "text-foreground" : ""}`}
        onClick={() => onSort(field, initialDirection)}
      >
        <span>{label}</span>
        <Icon
          aria-hidden="true"
          className={`h-3.5 w-3.5 shrink-0 ${active ? "text-primary" : "text-muted-foreground/50 group-hover:text-muted-foreground"}`}
        />
      </button>
    </TableHead>
  );
}
