import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { translate, useLanguage } from "@/lib/i18n";
import { GitFork, GitMerge, LockKeyhole, Pencil, Search, X } from "lucide-react";
import { useState } from "react";

import { EmptyState } from "@/components/EmptyState";
import { TrackerDot, isPublic } from "@/components/trackers";
import { TrackerChange, TrackerRow, TrackerSettingsData } from "@/lib/settings";
import { settingInput } from "@/pages/settings/fields";
export function TrackerGroups({
  data,
  error,
  stage,
}: {
  data: TrackerSettingsData | null;
  error: string;
  stage: (draft: TrackerSettingsData, change: TrackerChange) => void;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<{
    kind: "merge" | "rename" | "split";
    hosts: string[];
    name: string;
  } | null>(null);
  const [alias, setAlias] = useState("");
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const grouped = new Map<string, TrackerRow[]>();
  for (const row of data?.rows ?? []) {
    if (isPublic(row.alias)) continue;
    const group = grouped.get(row.alias) ?? [];
    group.push(row);
    grouped.set(row.alias, group);
  }
  const groups = [...grouped].sort(([a], [b]) => a.localeCompare(b));
  const chosen = groups.filter(
    ([name, members]) => selected.includes(name) && members.every((row) => !row.configured),
  );
  const visible = groups.filter(([name, members]) =>
    [name, ...members.map((row) => row.host), ...(data?.groups[name] ?? [])]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const begin = (kind: "merge" | "rename" | "split", hosts: string[], name: string) => {
    setEditing({ kind, hosts, name });
    setAlias(name);
    setSaveError("");
  };
  const save = async () => {
    if (!editing || !data) return;
    setSaving(true);
    setSaveError("");
    try {
      const name = alias.trim();
      if (editing.kind !== "split" && (!name || data.rows.some((r) => r.configured && r.alias === name)))
        throw Error(t("Managed externally"));
      const rows = data.rows.map((r) =>
        editing.hosts.includes(r.host) ? { ...r, alias: editing.kind === "split" ? r.host : name } : r,
      );
      const next: Record<string, string[]> = structuredClone(data.groups);
      for (const key of Object.keys(next)) {
        next[key] = next[key].filter((host) => !editing.hosts.includes(host));
        if (!next[key].length) delete next[key];
      }
      const map = new Map(Object.entries(next));
      for (const r of rows.filter((r) => editing.hosts.includes(r.host)))
        map.set(r.alias, [...(map.get(r.alias) ?? []), r.host]);
      stage(
        { ...data, rows, groups: Object.fromEntries(map) },
        {
          hosts: editing.hosts,
          alias: editing.kind === "split" ? "" : name,
          split: editing.kind === "split",
        },
      );
      setSelected([]);
      setEditing(null);
    } catch (reason) {
      setSaveError(String(reason));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="space-y-2">
      <Card className="space-y-3 p-5 tracker-editor">
        <div className="tracker-tools">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              aria-label={t("Search trackers…")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("Search trackers…")}
              className={`${settingInput} w-full pl-9`}
            />
          </div>
          {chosen.length > 0 && (
            <div className="tracker-selection">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={t("Cancel")}
                onClick={() => setSelected([])}
              >
                <X size={14} />
              </Button>
              <Button
                size="sm"
                variant="outline"
                title={t("Merge selected trackers")}
                aria-label={t("Merge selected trackers")}
                disabled={chosen.length < 2 || saving || !!editing}
                onClick={() =>
                  begin(
                    "merge",
                    chosen.flatMap(([, members]) => members.map((row) => row.host)),
                    chosen[0][0],
                  )
                }
              >
                <GitMerge />
                {t("Merge")} ({chosen.length})
              </Button>
            </div>
          )}
        </div>
        {(error || saveError) && !editing && (
          <p role="alert" className="text-sm text-destructive">
            {saveError || error}
          </p>
        )}
        <div className="max-h-[380px] overflow-y-auto rounded-md border border-border/70 bg-background/30">
          {!data && !error ? (
            <EmptyState message={t("Loading…")} />
          ) : visible.length === 0 ? (
            <EmptyState message={t("No tracker groups.")} />
          ) : (
            <ul className="divide-y divide-border/60">
              {visible.map(([name, members]) => {
                const locked = members.some((row) => row.configured);
                const checked = selected.includes(name);
                const domains = [
                  ...new Set([...members.map((row) => row.host), ...(data?.groups[name] ?? [])]),
                ].sort();
                return (
                  <li
                    key={name}
                    className={`flex items-center gap-3 px-3 py-2.5 ${checked ? "bg-primary/10" : "hover:bg-muted/40"}`}
                  >
                    <Checkbox
                      checked={checked}
                      aria-label={`${t("Select")} ${name}`}
                      disabled={locked || saving || !!editing}
                      onCheckedChange={() =>
                        setSelected((previous) =>
                          checked ? previous.filter((value) => value !== name) : [...previous, name],
                        )
                      }
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center font-medium text-sm">
                        <TrackerDot name={name} />
                        <span className="truncate" title={name}>
                          {name}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                        {domains.map((host) => (
                          <span key={host} className="break-all">
                            {host}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="shrink-0">
                      {locked ? (
                        <span
                          className="inline-flex p-2 text-muted-foreground"
                          title={t("Managed externally")}
                          aria-label={t("Managed externally")}
                        >
                          <LockKeyhole className="h-4 w-4" />
                        </span>
                      ) : (
                        <div className="flex justify-end gap-0.5">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            title={t("Rename")}
                            aria-label={`${t("Rename")} ${name}`}
                            disabled={saving || !!editing}
                            onClick={() =>
                              begin(
                                "rename",
                                members.map((row) => row.host),
                                name,
                              )
                            }
                          >
                            <Pencil />
                          </Button>
                          {members.length > 1 && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              title={t("Split")}
                              aria-label={`${t("Split")} ${name}`}
                              disabled={saving || !!editing}
                              onClick={() =>
                                begin(
                                  "split",
                                  members.map((row) => row.host),
                                  name,
                                )
                              }
                            >
                              <GitFork />
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Card>
      {editing && (
        <Modal
          open
          onClose={() => setEditing(null)}
          title={
            editing.kind === "merge"
              ? t("Merge selected trackers?")
              : editing.kind === "rename"
                ? t("Rename") + " " + editing.name
                : t("Split tracker group") + " " + editing.name + "?"
          }
          description={t(
            editing.kind === "merge"
              ? "Show these trackers as one group."
              : editing.kind === "rename"
                ? "Choose a new display name for this tracker."
                : "Restore separate tracker entries for these domains.",
          )}
        >
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {editing.kind !== "rename" && (
              <div className="max-h-32 overflow-auto text-xs text-muted-foreground">
                {editing.hosts.map((host) => (
                  <div key={host}>{host}</div>
                ))}
              </div>
            )}
            {editing.kind !== "split" && (
              <label className="block space-y-1.5 text-sm font-medium">
                <span>{t("Group name")}</span>
                <Input
                  autoFocus
                  aria-label={t("Group name")}
                  value={alias}
                  onChange={(event) => setAlias(event.target.value)}
                  maxLength={80}
                  required
                  className={`${settingInput} w-full`}
                />
              </label>
            )}
            {saveError && (
              <p role="alert" className="text-sm text-destructive">
                {saveError}
              </p>
            )}
            <div className="flex items-stretch justify-end gap-2">
              <Button
                size="sm"
                className="h-auto min-h-8 whitespace-normal py-1.5"
                variant="outline"
                type="button"
                disabled={saving}
                onClick={() => setEditing(null)}
              >
                {t("Cancel")}
              </Button>
              <Button
                size="sm"
                className="h-auto min-h-8 whitespace-normal py-1.5"
                type="submit"
                disabled={saving || (editing.kind !== "split" && (!alias.trim() || isPublic(alias.trim())))}
              >
                {t(editing.kind === "split" ? "Split" : editing.kind === "merge" ? "Merge" : "Rename")}
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
