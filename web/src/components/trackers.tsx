import { Hint } from "@/components/ui/tooltip";
import { trackerColor } from "@/lib/tracker";
import { translate, useLanguage } from "@/lib/i18n";
import { GitFork, Trash2 } from "lucide-react";
import { createContext, useContext } from "react";

export const TrackerContext = createContext<{
  groups: Record<string, string[]>;
  torrentHosts: Record<string, string[]>;
  hidePublic: boolean;
}>({
  groups: {},
  torrentHosts: {},
  hidePublic: false,
});
export const isPublic = (name: string) => name.toLowerCase() === "public";
export const displayCategory = (category: string) => category.replace(/\.cross$/i, "");

export function CrossSeedIndicator() {
  const label = translate(useLanguage(), "Cross-seed");
  return (
    <Hint label={label}>
      <span
        tabIndex={0}
        className="ml-2 inline-flex shrink-0 items-center text-muted-foreground"
        aria-label={label}
      >
        <GitFork className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </Hint>
  );
}

export function DeletedIndicator() {
  const label = translate(useLanguage(), "Deleted");
  return (
    <Hint label={label}>
      <span
        tabIndex={0}
        className="ml-2 inline-flex shrink-0 items-center text-muted-foreground"
        aria-label={label}
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    </Hint>
  );
}

export function TrackerDot({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="mr-1.5 inline-block h-2 w-2 shrink-0 rounded-full"
      style={{ backgroundColor: trackerColor(name) }}
    />
  );
}

type TrackerMember = { hash?: string; tracker: string };

export function TrackerLabel({
  name,
  members,
  focusable = true,
  showTooltip = true,
  className,
}: {
  name: string;
  members?: TrackerMember[];
  focusable?: boolean;
  showTooltip?: boolean;
  className?: string;
}) {
  const { groups, torrentHosts } = useContext(TrackerContext);
  // A row without hash metadata must never imply every host in the group was used.
  const domains = members
    ? [
        ...new Set(
          members.flatMap(({ hash, tracker }) =>
            hash && tracker === name ? (torrentHosts[hash] ?? []) : [],
          ),
        ),
      ].sort()
    : groups[name];
  const hasDetails = domains?.length > 0;
  const label = (
    <span
      className={["inline-flex items-center whitespace-nowrap text-muted-foreground", className]
        .filter(Boolean)
        .join(" ")}
      tabIndex={hasDetails && focusable ? 0 : undefined}
    >
      <TrackerDot name={name} />
      {name}
    </span>
  );
  return hasDetails && showTooltip ? <Hint label={domains.join("\n")}>{label}</Hint> : label;
}
