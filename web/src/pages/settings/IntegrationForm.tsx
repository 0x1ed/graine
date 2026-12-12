import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { translate, useLanguage } from "@/lib/i18n";
import { Check } from "lucide-react";
import { useContext, useState } from "react";

import {
  ConnectionContext,
  IntegrationConfig,
  IntegrationDraft,
  IntegrationName,
  validAddress,
} from "@/lib/settings";
import { SettingRow, Toggle, settingInput } from "@/pages/settings/fields";
export function IntegrationForm({
  name,
  config,
  draft,
  change,
  callback,
  apply,
  dirty,
  saving,
  reload,
}: {
  name: IntegrationName;
  config: IntegrationConfig;
  draft: IntegrationDraft;
  change: (value: Partial<IntegrationDraft>) => void;
  callback: string;
  apply: boolean;
  dirty: boolean;
  saving: boolean;
  reload: () => Promise<void>;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const { address, api_key: key, filter_ids: filterIds } = draft;
  const connections = useContext(ConnectionContext);
  const report = connections.statuses[name]?.report;
  const [busy, setBusy] = useState(false);
  const valid = validAddress(address) && validAddress(callback);
  const run = async (operation: "inspect" | "connect" | "disconnect") => {
    setBusy(true);
    try {
      const body =
        operation === "inspect"
          ? {
              operation,
              address: address.trim(),
              api_key: key || undefined,
              webhook_address: callback.trim(),
              filter_ids: filterIds,
            }
          : { operation };
      if ((await connections.check(name, `/api/integrations/${name}`, body)) && operation !== "inspect")
        await reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <div className="service-grid">
        <SettingRow label={t("Address")}>
          <Input
            aria-label={t("Address")}
            className={`${settingInput} w-56 max-w-full sm:w-64`}
            value={address}
            disabled={busy || saving}
            onChange={(event) => change({ address: event.target.value, filter_ids: null })}
          />
        </SettingRow>
        <SettingRow
          label={t("API key")}
          description={config.key_locked ? t("Managed externally") : undefined}
        >
          <Input
            type="password"
            autoComplete="new-password"
            aria-label={t("API key")}
            className={`${settingInput} w-56 max-w-full sm:w-64 disabled:opacity-50`}
            value={key}
            disabled={config.key_locked || busy || saving}
            placeholder={config.key_set ? "••••••••" : ""}
            onChange={(event) => change({ api_key: event.target.value })}
          />
        </SettingRow>
        {report?.filters && (
          <div className="col-span-full space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-medium">{t("Filters")}</div>
              {filterIds !== null && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy || saving}
                  onClick={() => {
                    change({ filter_ids: null });
                    connections.invalidate(name);
                  }}
                >
                  {t("Automatic selection")}
                </Button>
              )}
            </div>
            <div className="max-h-64 divide-y divide-border/50 overflow-auto rounded-md border bg-background">
              {report.filters.map((filter) => (
                <div key={filter.id} className="flex items-center gap-2 px-3 py-2">
                  <span className="min-w-0 flex-1 break-words text-sm">{filter.name}</span>
                  {filter.connected && <Check className="h-4 w-4 text-primary" aria-label={t("Connected")} />}
                  <Toggle
                    label={filter.name}
                    hideLabel
                    checked={filterIds === null ? filter.selected : filterIds.includes(filter.id)}
                    disabled={busy || saving}
                    onChange={(enabled) => {
                      const current = filterIds ?? report.filters!.filter((f) => f.selected).map((f) => f.id);
                      change({
                        filter_ids: enabled
                          ? [...current, filter.id]
                          : current.filter((id) => id !== filter.id),
                      });
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="py-3">
        <div className="flex flex-wrap items-center justify-end gap-2">
          {report && !!report.connected && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy || saving || !apply || dirty}
              onClick={() => void run("disconnect")}
            >
              {t("Disconnect")}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || saving || !valid}
            onClick={() => void run("inspect")}
          >
            {t("Test connection")}
          </Button>
          <span
            title={
              dirty ? t("Save changes before connecting.") : !apply ? t("Apply changes is off.") : undefined
            }
          >
            <Button
              type="button"
              size="sm"
              disabled={busy || saving || !valid || !apply || dirty}
              onClick={() => void run("connect")}
            >
              {t("Connect")}
            </Button>
          </span>
        </div>
      </div>
    </div>
  );
}
