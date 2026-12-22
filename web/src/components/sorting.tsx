import { TableHead } from "@/components/ui/table";
import { ArrowDown, ArrowUp } from "lucide-react";

export type SortDirection = "asc" | "desc";
export type SortState<Key extends string> = { key: Key; direction: SortDirection; stage: 1 | 2 };
export type RankingSortKey = "rank" | "name" | "category" | "activity" | "added" | "score" | "cost" | "uploaded";
export type LeaderboardSortKey = "rank" | "name" | "category" | "activity" | "added" | "net";

// Avoid subtracting infinities when comparing clusters with zero removable cost.
export function compareNumeric(a: number, b: number): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

export function nextSort<Key extends string>(
  previous: SortState<Key> | null,
  key: Key,
  initialDirection: SortDirection,
  defaultKey: Key,
): SortState<Key> | null {
  if (!previous) {
    return {
      key,
      direction:
        key === defaultKey
          ? initialDirection === "asc" ? "desc" : "asc"
          : initialDirection,
      stage: 1,
    };
  }
  if (previous.key !== key) return { key, direction: initialDirection, stage: 1 };
  if (previous.stage === 1) {
    return {
      key,
      direction: previous.direction === "asc" ? "desc" : "asc",
      stage: 2,
    };
  }
  return null;
}

export function SortableHead<Key extends string>({
  label,
  field,
  sort,
  onSort,
  initialDirection = "asc",
  defaultSort = false,
  className = "",
}: {
  label: string;
  field: Key;
  sort: SortState<Key> | null;
  onSort: (field: Key, initialDirection: SortDirection) => void;
  initialDirection?: SortDirection;
  defaultSort?: boolean;
  className?: string;
}) {
  const direction = sort && sort.key === field ? sort.direction : null;
  const defaultActive = !sort && defaultSort;
  const Icon = direction === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead
      className={className}
      aria-sort={
        direction
          ? direction === "asc" ? "ascending" : "descending"
          : defaultActive
            ? initialDirection === "asc" ? "ascending" : "descending"
            : "none"
      }
    >
      <button
        type="button"
        className={`group flex w-full items-center justify-start gap-1.5 whitespace-nowrap text-left transition-colors hover:text-foreground focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${direction ? "text-foreground" : ""}`}
        onClick={() => onSort(field, initialDirection)}
      >
        <span>{label}</span>
        <span aria-hidden="true" className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {direction && <Icon className="h-3.5 w-3.5 text-primary" />}
        </span>
      </button>
    </TableHead>
  );
}
