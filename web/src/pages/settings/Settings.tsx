import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { AlertCancel, Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ToggleGroup } from "@/components/ui/toggle-group";
import { Hint } from "@/components/ui/tooltip";
import { formatDate } from "@/lib/format";
import { translate, useLanguage } from "@/lib/i18n";
import { Check, Film, HardDrive, Sprout, Monitor, Moon, RadioTower, RotateCcw, Sun } from "lucide-react";
import { useEffect, useContext, useState } from "react";

import {
  Appearance,
  ConnectionContext,
  ConnectionStatus,
  INTEGRATIONS,
  IntegrationDraft,
  IntegrationName,
  Palette,
  Preferences,
  SERVICE_LABELS,
  SERVICE_NAMES,
  ServiceName,
  SettingsData,
  TrackerChange,
  TrackerSettingsData,
  integrationDrafts,
  validAddress,
} from "@/lib/settings";
import { CategoryPicker, SettingRow, Toggle, numberInput, settingInput } from "@/pages/settings/fields";
import { IntegrationForm } from "@/pages/settings/IntegrationForm";
import { TrackerGroups } from "@/pages/settings/TrackerGroups";
function connectionLabel(status: ConnectionStatus | undefined, t: (key: string) => string) {
  if (status?.state === "checking") return t("Testing…");
  if (status?.state === "error") return status.error || t("Connection failed");
  if (status?.state === "unconfigured") return t("Not configured");
  if (status?.state !== "ok") return t("Not tested");
  const connected = status.report?.connected;
  const webhook =
    typeof connected === "number"
      ? `${connected} ${t("connected filters")}`
      : connected === true
        ? t("Webhook connected")
        : connected === false
          ? t("No webhook connected")
          : "";
  return [t("Connection successful"), status.report?.callback ? webhook : ""].filter(Boolean).join(" · ");
}

function ConnectionDot({ status }: { status?: ConnectionStatus }) {
  const color =
    status?.state === "ok"
      ? "bg-emerald-500"
      : status?.state === "error"
        ? "bg-red-500"
        : status?.state === "checking"
          ? "bg-amber-400 animate-pulse"
          : "bg-muted-foreground/50";
  return <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${color}`} />;
}

export function SettingsPage({
  settings,
  saving,
  error,
  update,
  trackers,
  trackerError,
  reload,
}: {
  settings: SettingsData | null;
  saving: boolean;
  error: string;
  update: (patch: Preferences) => Promise<boolean>;
  trackers: TrackerSettingsData | null;
  trackerError: string;
  reload: () => Promise<void>;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  return (
    <section className="space-y-5 pt-5">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!settings && !error && <p className="text-sm text-muted-foreground">{t("Loading…")}</p>}
      {settings && (
        <SettingsForm
          key={JSON.stringify([settings.management, settings.password_set, settings.password_locked, settings.authentication])}
          settings={settings}
          saving={saving}
          update={update}
          trackers={trackers}
          trackerError={trackerError}
          reload={reload}
        />
      )}
    </section>
  );
}

function SettingsForm({
  settings,
  saving,
  update,
  trackers,
  trackerError,
  reload,
}: {
  settings: SettingsData;
  saving: boolean;
  update: (patch: Preferences) => Promise<boolean>;
  trackers: TrackerSettingsData | null;
  trackerError: string;
  reload: () => Promise<void>;
}) {
  const language = useLanguage();
  const t = (key: string) => translate(language, key);
  const policy = settings.management;
  const [grace, setGrace] = useState(String(policy.grace_days));
  const [high, setHigh] = useState(String(Math.round(policy.high_watermark * 10000) / 100));
  const [low, setLow] = useState(String(Math.round(policy.low_watermark * 10000) / 100));
  const [interval, setIntervalValue] = useState(String(policy.interval_seconds / 60));
  const [applyChanges, setApplyChanges] = useState(policy.apply);
  const [categories, setCategories] = useState(policy.managed_categories);
  const { theme, setTheme, palette, setPalette, panel, setPanel, discard, setDirty } =
    useContext(Appearance)!;
  const [pending, setPending] = useState<TrackerSettingsData | null>(null);
  const [changes, setChanges] = useState<TrackerChange[]>([]);
  const [hide, setHide] = useState(settings.hide_public_trackers);

  const authConfig = settings.authentication.config;
  const [authEnabled, setAuthEnabled] = useState(authConfig.enabled);
  const [sessionSecretFile, setSessionSecretFile] = useState(authConfig.session_secret_file ?? "");
  const [cookieSecure, setCookieSecure] = useState(authConfig.cookie_secure);
  const [currentAuthPassword, setCurrentAuthPassword] = useState("");
  const [newAuthPassword, setNewAuthPassword] = useState("");
  const [confirmAuthPassword, setConfirmAuthPassword] = useState("");
  const [changingAuthPassword, setChangingAuthPassword] = useState(false);
  const [authPasswordError, setAuthPasswordError] = useState("");
  const [authPasswordSaved, setAuthPasswordSaved] = useState(false);
  const [oidcEnabled, setOidcEnabled] = useState(!!authConfig.oidc);
  const [oidcIssuer, setOidcIssuer] = useState(authConfig.oidc?.issuer_url ?? "");
  const [oidcClientId, setOidcClientId] = useState(authConfig.oidc?.client_id ?? "");
  const [oidcClientSecretFile, setOidcClientSecretFile] = useState(authConfig.oidc?.client_secret_file ?? "");
  const [oidcRedirectUrl, setOidcRedirectUrl] = useState(authConfig.oidc?.redirect_url ?? "");
  const [oidcAllowedSubjects, setOidcAllowedSubjects] = useState(authConfig.oidc?.allowed_subjects.join("\n") ?? "");

  const [address, setAddress] = useState(policy.qbittorrent_address);
  const [username, setUsername] = useState(policy.username);
  const [password, setPassword] = useState("");
  const [diskPath, setDiskPath] = useState(policy.disk_path);
  const [selectedService, setSelectedService] = useState<ServiceName>("qbittorrent");
  const [callback, setCallback] = useState(settings.webhook_address);
  const [drafts, setDrafts] = useState(() => integrationDrafts(settings));
  const connections = useContext(ConnectionContext);
  const changeDraft = (name: IntegrationName, change: Partial<IntegrationDraft>) => {
    if (change.address !== undefined || change.api_key !== undefined) connections.invalidate(name);
    setDrafts((previous) => ({ ...previous, [name]: { ...previous[name], ...change } }));
  };
  const [testingQbit, setTestingQbit] = useState(false);
  const testQbit = async () => {
    setTestingQbit(true);
    try {
      await connections.check("qbittorrent", "/api/qbittorrent/test", {
        address: address.trim(),
        username: username.trim(),
        password: password || undefined,
      });
    } finally {
      setTestingQbit(false);
    }
  };
  const [confirm, setConfirm] = useState(false);

  const themes = [
    { value: "system", label: "System", icon: Monitor },
    { value: "light", label: "Light", icon: Sun },
    { value: "dark", label: "Dark", icon: Moon },
  ] as const;
  const patch: Preferences = {};
  if (changes.length) patch.tracker_changes = changes;
  if (palette !== settings.palette) patch.palette = palette;
  if (theme !== settings.theme) patch.theme = theme;
  if (hide !== settings.hide_public_trackers) patch.hide_public_trackers = hide;
  if (address.trim() !== policy.qbittorrent_address) patch.qbittorrent_address = address.trim();
  if (username.trim() !== policy.username) patch.username = username.trim();
  if (password && !settings.password_locked) patch.password = password;
  if (diskPath.trim() !== policy.disk_path) patch.disk_path = diskPath.trim();
  if (Number(grace) !== policy.grace_days) patch.grace_days = Number(grace);
  if (Number(high) / 100 !== policy.high_watermark) patch.high_watermark = Number(high) / 100;
  if (Number(low) / 100 !== policy.low_watermark) patch.low_watermark = Number(low) / 100;
  if (Math.round(Number(interval) * 60) !== policy.interval_seconds)
    patch.interval_seconds = Math.round(Number(interval) * 60);
  if (applyChanges !== policy.apply && !settings.apply_locked) patch.apply = applyChanges;
  if (JSON.stringify(categories) !== JSON.stringify(policy.managed_categories))
    patch.managed_categories = categories;
  if (callback.trim() !== settings.webhook_address) patch.webhook_address = callback.trim();
  const integrationChanges: Partial<Record<IntegrationName, IntegrationDraft>> = {};
  for (const name of INTEGRATIONS) {
    const draft = drafts[name];
    const original = settings.integrations[name];
    if (
      draft.address.trim() !== original.address ||
      draft.api_key ||
      JSON.stringify(draft.filter_ids) !== JSON.stringify(original.filter_ids)
    ) {
      integrationChanges[name] = { ...draft, address: draft.address.trim() };
    }
  }
  if (Object.keys(integrationChanges).length) patch.integrations = integrationChanges;
  const authDraft = {
    enabled: authEnabled,
    session_secret_file: sessionSecretFile.trim() || null,
    cookie_secure: cookieSecure,
    local: authConfig.local ?? null,
    oidc: oidcEnabled
      ? {
          issuer_url: oidcIssuer.trim(),
          client_id: oidcClientId.trim(),
          client_secret_file: oidcClientSecretFile.trim(),
          redirect_url: oidcRedirectUrl.trim(),
          allowed_subjects: oidcAllowedSubjects.split(/[\n,]/).map((value) => value.trim()).filter(Boolean),
        }
      : null,
  };
  if (JSON.stringify(authDraft) !== JSON.stringify(authConfig)) patch.auth = authDraft;
  const authValid =
    !authEnabled ||
    !oidcEnabled ||
    (validAddress(oidcIssuer) &&
      !!oidcClientId.trim() &&
      !!oidcClientSecretFile.trim() &&
      validAddress(oidcRedirectUrl));
  const valid =
    authValid &&
    validAddress(callback) &&
    INTEGRATIONS.every((name) => !drafts[name].address.trim() || validAddress(drafts[name].address)) &&
    validAddress(address) &&
    !!username.trim() &&
    !!diskPath.trim() &&
    grace !== "" &&
    high !== "" &&
    low !== "" &&
    interval !== "" &&
    Number.isSafeInteger(Number(grace)) &&
    Number(grace) >= 0 &&
    Number(low) >= 0 &&
    Number(high) <= 100 &&
    Number(low) < Number(high) &&
    Math.round(Number(interval) * 60) > 0 &&
    Number.isSafeInteger(Math.round(Number(interval) * 60)) &&
    categories.length > 0;
  const reset = async () => {
    await update({ reset: true });
  };
  const changeAuthPassword = async () => {
    setChangingAuthPassword(true);
    setAuthPasswordError("");
    setAuthPasswordSaved(false);
    try {
      const response = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          current_password: currentAuthPassword,
          new_password: newAuthPassword,
        }),
      });
      if (!response.ok) {
        if (response.status === 401) throw new Error(t("Current password is incorrect."));
        if (response.status === 400) throw new Error(t("New password must be at least 12 characters."));
        throw new Error(t("Could not change the password."));
      }
      setCurrentAuthPassword("");
      setNewAuthPassword("");
      setConfirmAuthPassword("");
      setAuthPasswordSaved(true);
    } catch (reason) {
      setAuthPasswordError(reason instanceof Error ? reason.message : t("Could not change the password."));
    } finally {
      setChangingAuthPassword(false);
    }
  };
  const save = async () => {
    if (await update(patch)) {
      if (pending) {
        setPending(null);
        setChanges([]);
        await reload();
      }
      setPassword("");
      setDrafts(
        (previous) =>
          Object.fromEntries(
            INTEGRATIONS.map((name) => [name, { ...previous[name], api_key: "" }]),
          ) as Record<IntegrationName, IntegrationDraft>,
      );
    }
  };
  const inputRow = (label: string, value: string, change: (value: string) => void, description?: string) => (
    <SettingRow label={t(label)} description={description ? t(description) : undefined}>
      <Input
        required
        aria-label={t(label)}
        className={`${settingInput} w-56 max-w-full sm:w-64`}
        value={value}
        onChange={(event) => change(event.target.value)}
      />
    </SettingRow>
  );
  const dirty = Object.keys(patch).length > 0;
  useEffect(() => {
    setDirty(dirty);
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, setDirty]);
  return (
    <fieldset disabled={saving} className="settings-panel min-w-0">
      <nav className="subnav">
        {["Integrations", "Management", "Trackers", "Appearance", "Authentication"].map((k) => (
          <button key={k} aria-pressed={panel === k} onClick={() => setPanel(k)}>
            {t(k)}
          </button>
        ))}
        <button
          className="reset-settings"
          disabled={settings.apply_locked || saving}
          onClick={() => setConfirm(true)}
          title={t("Reset settings")}
        >
          <RotateCcw size={14} />
          {t("Reset settings")}
        </button>
      </nav>
      <section hidden={panel !== "Appearance"}>
        <div className="appearance">
          <div className="appearance-header">
            <strong>{t("Color scheme")}</strong>
            <ToggleGroup
              label={t("Theme")}
              value={theme}
              onChange={setTheme}
              options={themes.map(({ value, label, icon: Icon }) => [
                value,
                <>
                  <Icon size={15} />
                  {t(label)}
                </>,
              ])}
            />
          </div>
          <div className="look">
            {[
              ["ink", "Ink Green"],
              ["plum", "Plum"],
            ].map(([key, title]) => (
              <button key={key} aria-pressed={palette === key} onClick={() => setPalette(key as Palette)}>
                <div className={"mini " + key}>
                  <aside>
                    <Sprout size={15} />
                    <i />
                    <i />
                    <i />
                  </aside>
                  <div>
                    <b />
                    <i />
                    <i />
                    <i />
                  </div>
                </div>
                <span>
                  {t(title)}
                  {palette === key && <Check size={16} />}
                </span>
              </button>
            ))}
          </div>
        </div>
      </section>
      <section hidden={panel !== "Trackers"}>
        <div className="tracker-visibility">
          <SettingRow
            label={t("Hide public trackers")}
            description={t("Applies to charts and rankings across the dashboard.")}
          >
            <Toggle label={t("Hide public trackers")} hideLabel checked={hide} onChange={setHide} />
          </SettingRow>
        </div>
        <h3 className="mb-3">{t("Tracker groups")}</h3>
        <TrackerGroups
          data={pending ?? trackers}
          error={trackerError}
          stage={(draft, change) => {
            setPending(draft);
            setChanges((list) => [...list, change]);
          }}
        />
      </section>
      <form
        hidden={!["Integrations", "Management", "Authentication"].includes(panel)}
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (settings.apply_locked || !valid || saving || !Object.keys(patch).length) return;
          void save();
        }}
      >
        <section hidden={panel !== "Integrations"} className="integrations6">
          <div className="services">
            <nav>
              {SERVICE_NAMES.map((name) => {
                const current = connections.statuses[name];
                const required = name === "qbittorrent";
                const status =
                  current?.state === "checking"
                    ? current
                    : !required && !drafts[name].address.trim()
                      ? { state: "unconfigured" as const }
                      : required && current?.state !== "ok"
                        ? { state: "error" as const, error: connectionLabel(current, t) }
                        : current;
                const Icon = { qbittorrent: HardDrive, autobrr: RadioTower, sonarr: Monitor, radarr: Film }[
                  name
                ];
                const last = name === "qbittorrent" ? null : settings.integrations[name].last_received_at;
                return (
                  <Hint
                    key={name}
                    label={connectionLabel(status, t) + (last ? " · " + formatDate(last, language) : "")}
                  >
                    <button
                      type="button"
                      data-status={status?.state}
                      aria-label={SERVICE_LABELS[name] + " · " + connectionLabel(status, t)}
                      aria-pressed={selectedService === name}
                      onClick={() => setSelectedService(name)}
                    >
                      <Icon size={16} />
                      {SERVICE_LABELS[name]}
                      <ConnectionDot status={status} />
                    </button>
                  </Hint>
                );
              })}
            </nav>
            <div className="service-fields" data-client={selectedService}>
              <div hidden={selectedService !== "qbittorrent"}>
                <div className="service-grid">
                  {inputRow("Address", address, (value) => {
                    connections.invalidate("qbittorrent");
                    setAddress(value);
                  })}
                  {inputRow("Username", username, (value) => {
                    connections.invalidate("qbittorrent");
                    setUsername(value);
                  })}
                  <SettingRow
                    label={t("Password")}
                    description={settings.password_locked ? t("Managed externally") : undefined}
                  >
                    <Input
                      type="password"
                      autoComplete="new-password"
                      aria-label={t("Password")}
                      disabled={settings.password_locked || saving}
                      placeholder={
                        settings.password_locked
                          ? "••••••••"
                          : settings.password_set
                            ? t("Password saved")
                            : t("Enter password")
                      }
                      className={`${settingInput} w-56 max-w-full sm:w-64 disabled:opacity-50`}
                      value={password}
                      onChange={(event) => {
                        connections.invalidate("qbittorrent");
                        setPassword(event.target.value);
                      }}
                    />
                  </SettingRow>
                </div>
                <div className="flex items-center justify-end gap-3 py-3">
                  <Button
                    variant="outline"
                    type="button"
                    size="sm"
                    disabled={testingQbit || !address.trim() || !username.trim()}
                    onClick={() => void testQbit()}
                  >
                    {t("Test connection")}
                  </Button>
                </div>
              </div>
              {INTEGRATIONS.map((name) => (
                <div key={name} hidden={selectedService !== name}>
                  <IntegrationForm
                    name={name}
                    config={settings.integrations[name]}
                    draft={drafts[name]}
                    change={(value) => changeDraft(name, value)}
                    callback={callback}
                    apply={policy.apply}
                    dirty={!!integrationChanges[name] || !!patch.webhook_address || patch.apply !== undefined}
                    saving={saving}
                    reload={reload}
                  />
                </div>
              ))}
              {selectedService !== "qbittorrent" && (
                <div className="webhook-field">
                  <label htmlFor="cb5">
                    {t("Webhook address")}
                    <small>{t("Shared by Autobrr, Sonarr and Radarr")}</small>
                  </label>
                  <Input
                    id="cb5"
                    className={settingInput}
                    value={callback}
                    onChange={(e) => {
                      INTEGRATIONS.forEach(connections.invalidate);
                      setCallback(e.target.value);
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        </section>
        <section hidden={panel !== "Authentication"} className="space-y-4">
          <Card className="divide-y divide-border/50 px-5">
            <SettingRow label={t("Authentication")} description={t("Require a signed-in session for the dashboard and API.")}>
              <Toggle label={t("Authentication")} hideLabel checked={authEnabled} onChange={setAuthEnabled} />
            </SettingRow>
            <SettingRow label={t("Local account")} description={t("Local administrator login remains available when authentication is enabled, including when OIDC is configured.")}>
              <span className="text-sm text-muted-foreground">{settings.authentication.active.local_enabled ? t("Enabled") : t("Disabled")}</span>
            </SettingRow>
            <SettingRow label={t("Session secret file")} description={t("Optional external secret file. When empty, Graine stores a generated secret in SQLite.")}>
              <Input aria-label={t("Session secret file")} className={`${settingInput} w-56 max-w-full sm:w-64`} value={sessionSecretFile} onChange={(event) => setSessionSecretFile(event.target.value)} />
            </SettingRow>
            <SettingRow label={t("Secure cookies")} description={t("Keep enabled when Graine is served over HTTPS.")}>
              <Toggle label={t("Secure cookies")} hideLabel checked={cookieSecure} onChange={setCookieSecure} />
            </SettingRow>
            <SettingRow label={t("OpenID Connect")} description={t("Use your identity provider, such as Pocket ID.")}>
              <Toggle label={t("OpenID Connect")} hideLabel checked={oidcEnabled} onChange={setOidcEnabled} />
            </SettingRow>
            {oidcEnabled && (
              <>
                <SettingRow label={t("Issuer URL")}>
                  <Input aria-label={t("Issuer URL")} className={`${settingInput} w-56 max-w-full sm:w-64`} value={oidcIssuer} onChange={(event) => setOidcIssuer(event.target.value)} />
                </SettingRow>
                <SettingRow label={t("Client ID")}>
                  <Input aria-label={t("Client ID")} className={`${settingInput} w-56 max-w-full sm:w-64`} value={oidcClientId} onChange={(event) => setOidcClientId(event.target.value)} />
                </SettingRow>
                <SettingRow label={t("Client secret file")} description={t("Path to the OIDC client-secret file; its contents are never stored in Settings.")}>
                  <Input aria-label={t("Client secret file")} className={`${settingInput} w-56 max-w-full sm:w-64`} value={oidcClientSecretFile} onChange={(event) => setOidcClientSecretFile(event.target.value)} />
                </SettingRow>
                <SettingRow label={t("Redirect URL")}>
                  <Input aria-label={t("Redirect URL")} className={`${settingInput} w-56 max-w-full sm:w-64`} value={oidcRedirectUrl} onChange={(event) => setOidcRedirectUrl(event.target.value)} />
                </SettingRow>
                <SettingRow label={t("Allowed subjects")} description={t("Optional OIDC subject allowlist; one subject per line. Empty allows any authenticated issuer account.")}>
                  <textarea aria-label={t("Allowed subjects")} className={`${settingInput} min-h-20 w-56 max-w-full resize-y sm:w-64`} value={oidcAllowedSubjects} onChange={(event) => setOidcAllowedSubjects(event.target.value)} />
                </SettingRow>
              </>
            )}
            {settings.authentication.active.enabled && (
              <div className="space-y-3 py-4">
                <div>
                  <h3 className="text-sm font-medium">{t("Change local password")}</h3>
                  <p className="mt-1 text-xs text-muted-foreground">{t("The password is stored as a salted hash in SQLite. Use at least 12 characters.")}</p>
                </div>
                <label className="grid gap-1.5 text-sm font-medium">
                  {t("Current password")}
                  <Input type="password" autoComplete="current-password" value={currentAuthPassword} onChange={(event) => setCurrentAuthPassword(event.target.value)} />
                </label>
                <label className="grid gap-1.5 text-sm font-medium">
                  {t("New password")}
                  <Input type="password" autoComplete="new-password" value={newAuthPassword} onChange={(event) => setNewAuthPassword(event.target.value)} />
                </label>
                <label className="grid gap-1.5 text-sm font-medium">
                  {t("Confirm new password")}
                  <Input type="password" autoComplete="new-password" value={confirmAuthPassword} onChange={(event) => setConfirmAuthPassword(event.target.value)} />
                </label>
                {newAuthPassword && confirmAuthPassword && newAuthPassword !== confirmAuthPassword && (
                  <p className="text-sm text-destructive">{t("Passwords do not match.")}</p>
                )}
                {authPasswordError && <p role="alert" className="text-sm text-destructive">{authPasswordError}</p>}
                {authPasswordSaved && <p role="status" className="text-sm text-muted-foreground">{t("Password updated.")}</p>}
                <Button type="button" variant="outline" size="sm" disabled={changingAuthPassword || !currentAuthPassword || newAuthPassword.length < 12 || newAuthPassword !== confirmAuthPassword} onClick={() => void changeAuthPassword()}>
                  {changingAuthPassword ? t("Saving…") : t("Change password")}
                </Button>
              </div>
            )}
          </Card>
          <p className="px-1 text-xs text-muted-foreground">
            {t("Authentication settings are saved in SQLite and take effect after restarting Graine. Password changes take effect immediately. Secret-file contents are never sent to the browser.")}
          </p>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-muted-foreground">
              {t("Active now")}: {settings.authentication.active.enabled ? t("Enabled") : t("Disabled")}
            </span>
            <Button type="button" variant="outline" size="sm" disabled={!settings.authentication.override || saving} onClick={() => { void (async () => { if (await update({ use_config_auth: true })) await reload(); })(); }}>
              {t("Use config.toml")}
            </Button>
          </div>
        </section>
        <section hidden={panel !== "Management"}>
          <Card className="divide-y divide-border/50 px-5">
            {inputRow("Managed filesystem", diskPath, setDiskPath, "Filesystem monitored for disk usage.")}
            <SettingRow
              label={t("Apply changes")}
              description={t("Enable automatic runs, torrent deletion and integration setup.")}
            >
              <Toggle
                label={t("Apply changes")}
                hideLabel
                checked={applyChanges}
                disabled={saving || settings.apply_locked}
                onChange={setApplyChanges}
              />
            </SettingRow>
            <SettingRow label={t("Run interval")} description={t("Time between automatic management runs.")}>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min="0.016"
                  step="any"
                  required
                  aria-label={t("Run interval")}
                  className={numberInput}
                  value={interval}
                  onChange={(event) => setIntervalValue(event.target.value)}
                />
                <span className="text-xs text-muted-foreground">{t("minutes")}</span>
              </div>
            </SettingRow>
            <SettingRow
              label={t("Grace period")}
              description={t("Minimum seeding time before a torrent can be removed.")}
            >
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min="0"
                  step="1"
                  required
                  aria-label={t("Grace period")}
                  className={numberInput}
                  value={grace}
                  onChange={(event) => setGrace(event.target.value)}
                />
                <span className="text-xs text-muted-foreground">{t("days")}</span>
              </div>
            </SettingRow>
            <SettingRow
              label={t("Disk usage limits")}
              description={t("Start removing torrents at the upper limit, stop at the lower limit.")}
            >
              <div className="flex items-center gap-3">
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>{t("Upper")}</span>
                  <div className="flex items-center gap-1">
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      required
                      className={numberInput}
                      value={high}
                      onChange={(event) => setHigh(event.target.value)}
                    />
                    %
                  </div>
                </label>
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>{t("Lower")}</span>
                  <div className="flex items-center gap-1">
                    <Input
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      required
                      className={numberInput}
                      value={low}
                      onChange={(event) => setLow(event.target.value)}
                    />
                    %
                  </div>
                </label>
              </div>
            </SettingRow>
            <div className="space-y-3 py-4">
              <div>
                <div className="text-sm font-medium">{t("Managed categories")}</div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {t("Only torrents in these categories and their .cross variants are managed.")}
                </p>
              </div>
              <CategoryPicker
                values={categories}
                available={settings.available_categories ?? []}
                onChange={setCategories}
                disabled={saving}
              />
              {!categories.length && (
                <p className="text-xs text-destructive">{t("Select at least one category.")}</p>
              )}
            </div>
          </Card>
        </section>
      </form>
      {dirty && (
        <div className="save-bar">
          <span>
            {t(
              settings.apply_locked
                ? "Read-only fixture"
                : !valid
                  ? "Check the settings fields"
                  : "Unsaved changes",
            )}
          </span>
          <Button variant="ghost" disabled={saving} onClick={discard}>
            {t("Discard")}
          </Button>
          <Button disabled={!valid || saving || settings.apply_locked} onClick={() => void save()}>
            {t("Save changes")}
          </Button>
        </div>
      )}
      <Modal
        alert
        open={confirm}
        onClose={() => setConfirm(false)}
        title={t("Reset settings?")}
        description={t(
          "Reload the configured settings and discard temporary changes. Password and tracker groups will be kept.",
        )}
      >
        <div className="flex flex-wrap gap-2 justify-end">
          <AlertCancel asChild>
            <Button variant="outline">{t("Cancel")}</Button>
          </AlertCancel>
          <Button
            variant="destructive"
            onClick={() => {
              setConfirm(false);
              void reset();
            }}
          >
            {t("Reset settings")}
          </Button>
        </div>
      </Modal>
    </fieldset>
  );
}
