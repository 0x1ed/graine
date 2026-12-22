import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { AlertCancel, Modal } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup } from "@/components/ui/toggle-group";
import { Hint } from "@/components/ui/tooltip";
import { formatDate } from "@/lib/format";
import { translate, useLanguage } from "@/lib/i18n";
import { Check, Film, HardDrive, LogOut, Sprout, Monitor, Moon, RadioTower, RotateCcw, Sun } from "lucide-react";
import { useEffect, useContext, useRef, useState } from "react";

import {
  Appearance,
  AuthMode,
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

export type AuthModeUpdate = {
  enabled: boolean;
  mode: AuthMode;
  authenticated: boolean;
  local_enabled: boolean;
  oidc_enabled: boolean;
  oidc_auto_redirect: boolean;
};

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
  showLogout,
  onAuthModeChanged,
}: {
  settings: SettingsData | null;
  saving: boolean;
  error: string;
  update: (patch: Preferences) => Promise<boolean>;
  trackers: TrackerSettingsData | null;
  trackerError: string;
  reload: () => Promise<void>;
  showLogout: boolean;
  onAuthModeChanged: (status: AuthModeUpdate) => void;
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
          key={JSON.stringify([settings.management, settings.password_set, settings.password_locked])}
          settings={settings}
          saving={saving}
          update={update}
          trackers={trackers}
          trackerError={trackerError}
          reload={reload}
          showLogout={showLogout}
          onAuthModeChanged={onAuthModeChanged}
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
  showLogout,
  onAuthModeChanged,
}: {
  settings: SettingsData;
  saving: boolean;
  update: (patch: Preferences) => Promise<boolean>;
  trackers: TrackerSettingsData | null;
  trackerError: string;
  reload: () => Promise<void>;
  showLogout: boolean;
  onAuthModeChanged: (status: AuthModeUpdate) => void;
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

  const [currentAuthPassword, setCurrentAuthPassword] = useState("");
  const [newAuthPassword, setNewAuthPassword] = useState("");
  const [confirmAuthPassword, setConfirmAuthPassword] = useState("");
  const [changingAuthPassword, setChangingAuthPassword] = useState(false);
  const [authPasswordError, setAuthPasswordError] = useState("");
  const [authPasswordSaved, setAuthPasswordSaved] = useState(false);

  const oidc = settings.authentication.oidc;
  const [oidcIssuer, setOidcIssuer] = useState(oidc.issuer_url);
  const [oidcClientId, setOidcClientId] = useState(oidc.client_id);
  const [oidcClientSecret, setOidcClientSecret] = useState("");
  const [oidcRedirectUrl, setOidcRedirectUrl] = useState(oidc.redirect_url);
  const [oidcAutoRedirect, setOidcAutoRedirect] = useState(oidc.auto_redirect);
  const [oidcAllowedSubjects, setOidcAllowedSubjects] = useState(oidc.allowed_subjects.join("\n"));
  const [savingOidc, setSavingOidc] = useState(false);
  const [oidcError, setOidcError] = useState("");
  const [oidcSaved, setOidcSaved] = useState(false);
  const [savingAuthMode, setSavingAuthMode] = useState(false);
  const [authModeError, setAuthModeError] = useState("");
  const [confirmNoAuth, setConfirmNoAuth] = useState(false);
  const keepNoAuthSelection = useRef(false);
  const [authModeSelection, setAuthModeSelection] = useState<AuthMode>(settings.authentication.active.mode);

  useEffect(() => {
    setAuthModeSelection(settings.authentication.active.mode);
  }, [settings.authentication.active.mode]);

  useEffect(() => {
    setOidcIssuer(oidc.issuer_url);
    setOidcClientId(oidc.client_id);
    setOidcRedirectUrl(oidc.redirect_url);
    setOidcAutoRedirect(oidc.auto_redirect);
    setOidcAllowedSubjects(oidc.allowed_subjects.join("\n"));
  }, [oidc]);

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
  const valid =
    (patch.webhook_address === undefined || validAddress(callback)) &&
    Object.values(integrationChanges).every(
      (draft) => !draft.address.trim() || validAddress(draft.address),
    ) &&
    (patch.qbittorrent_address === undefined || validAddress(address)) &&
    (patch.username === undefined || !!username.trim()) &&
    (patch.disk_path === undefined || !!diskPath.trim()) &&
    (patch.grace_days === undefined ||
      (grace !== "" && Number.isSafeInteger(Number(grace)) && Number(grace) >= 0)) &&
    ((patch.high_watermark === undefined && patch.low_watermark === undefined) ||
      (low !== "" && high !== "" && Number(low) >= 0 && Number(high) <= 100 && Number(low) < Number(high))) &&
    (patch.interval_seconds === undefined ||
      (Math.round(Number(interval) * 60) > 0 &&
        Number.isSafeInteger(Math.round(Number(interval) * 60)))) &&
    (patch.managed_categories === undefined || categories.length > 0);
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
  const saveAuthMode = async (mode: AuthMode): Promise<AuthModeUpdate> => {
    const response = await fetch("/api/auth/mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error || t("Could not change authentication method."));
    return result as AuthModeUpdate;
  };

  const saveOidc = async () => {
    const response = await fetch("/api/auth/oidc", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        issuer_url: oidcIssuer,
        client_id: oidcClientId,
        client_secret: oidcClientSecret,
        redirect_url: oidcRedirectUrl,
        auto_redirect: oidcAutoRedirect,
        allowed_subjects: oidcAllowedSubjects.split("\n").map((value) => value.trim()).filter(Boolean),
      }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw new Error(result?.error || t("Could not save OIDC settings."));
    setOidcClientSecret("");
    setOidcSaved(true);
  };

  const oidcChanged =
    oidcIssuer.trim() !== oidc.issuer_url ||
    oidcClientId.trim() !== oidc.client_id ||
    oidcClientSecret.trim().length > 0 ||
    oidcRedirectUrl.trim() !== oidc.redirect_url ||
    oidcAutoRedirect !== oidc.auto_redirect ||
    oidcAllowedSubjects !== oidc.allowed_subjects.join("\n");
  const saveOidcConfig = authModeSelection === "oidc" && (!oidc.enabled || oidcChanged);
  const authModeChanged = authModeSelection !== settings.authentication.active.mode;
  const authDirty = settings.authentication.active.enabled && (authModeChanged || saveOidcConfig);
  const oidcValid =
    !!oidcIssuer.trim() &&
    !!oidcClientId.trim() &&
    !!oidcRedirectUrl.trim() &&
    (oidc.client_secret_set || !!oidcClientSecret.trim());

  const save = async () => {
    const preferenceChanges = Object.keys(patch).length > 0;
    if (preferenceChanges && !(await update(patch))) return;

    if (pending && preferenceChanges) {
      setPending(null);
      setChanges([]);
      await reload();
    }
    if (preferenceChanges) {
      setPassword("");
      setDrafts(
        (previous) =>
          Object.fromEntries(
            INTEGRATIONS.map((name) => [name, { ...previous[name], api_key: "" }]),
          ) as Record<IntegrationName, IntegrationDraft>,
      );
    }

    if (!authDirty) return;

    setAuthModeError("");
    setOidcError("");
    setSavingAuthMode(true);
    setSavingOidc(saveOidcConfig);
    let oidcConfigSaved = false;
    try {
      if (saveOidcConfig) {
        await saveOidc();
        oidcConfigSaved = true;
      }
      if (authModeChanged) {
        const result = await saveAuthMode(authModeSelection);
        onAuthModeChanged(result);
        if (result.authenticated) await reload();
      } else if (oidcConfigSaved) {
        await reload();
      }
      setOidcSaved(saveOidcConfig);
    } catch (reason) {
      if (oidcConfigSaved) await reload();
      const message = reason instanceof Error ? reason.message : t("Could not save authentication settings.");
      if (saveOidcConfig && !oidcConfigSaved) setOidcError(message);
      else setAuthModeError(message);
    } finally {
      setSavingAuthMode(false);
      setSavingOidc(false);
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
  const dirty = Object.keys(patch).length > 0 || authDirty;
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
  useEffect(() => () => setDirty(false), [setDirty]);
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
          <Card className="p-5 space-y-5">
            {settings.authentication.active.enabled && (
              <div>
                <SettingRow
                  label={t("Authentication method")}
                  description={t("Choose how users must authenticate to access Graine.")}
                >
                  <Select
                    value={authModeSelection}
                    onValueChange={(value) => {
                      const mode = value as AuthMode;
                      setAuthModeError("");
                      setAuthModeSelection(mode);
                      if (mode === "none") setConfirmNoAuth(true);
                    }}
                    disabled={savingAuthMode || savingOidc}
                  >
                    <SelectTrigger aria-label={t("Authentication method")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="local">{t("Local")}</SelectItem>
                      <SelectItem value="oidc">{t("OpenID Connect")}</SelectItem>
                      <SelectItem value="none">{t("None")}</SelectItem>
                    </SelectContent>
                  </Select>
                </SettingRow>
                {authModeError && <p role="alert" className="mt-3 text-sm text-destructive">{authModeError}</p>}
              </div>
            )}
            {settings.authentication.active.enabled && authModeSelection === "local" && (
              <div className="border-t pt-5">
                <h2 className="mb-1 text-sm font-semibold">{t("Local password")}</h2>
                <p className="mb-4 text-sm text-muted-foreground">{t("Change the password used to sign in to Graine.")}</p>
                <div className="grid max-w-md gap-3">
                  <label className="grid gap-1.5 text-sm font-medium">
                    {t("Current password")}
                    <Input type="password" autoComplete="current-password" value={currentAuthPassword} onChange={(event) => setCurrentAuthPassword(event.target.value)} />
                  </label>
                  <label className="grid gap-1.5 text-sm font-medium">
                    {t("New password")}
                    <Input type="password" autoComplete="new-password" value={newAuthPassword} onChange={(event) => setNewAuthPassword(event.target.value)} />
                    <span className="text-xs font-normal text-muted-foreground">{t("At least 12 characters.")}</span>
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
                  <div>
                    <Button type="button" size="sm" disabled={changingAuthPassword || !currentAuthPassword || newAuthPassword.length < 12 || newAuthPassword !== confirmAuthPassword} onClick={() => void changeAuthPassword()}>
                      {changingAuthPassword ? t("Saving…") : t("Change password")}
                    </Button>
                  </div>
                </div>
              </div>
            )}
            {settings.authentication.active.enabled && authModeSelection === "oidc" && (
            <div className="border-t pt-5">
                <h2 className="mb-1 text-sm font-semibold">{t("OpenID Connect")}</h2>
                <p className="mb-4 text-sm text-muted-foreground">{t("Configure an external identity provider for sign-in.")}</p>
                <div className="grid max-w-xl gap-3">
                  <label className="grid gap-1.5 text-sm font-medium">
                    {t("Issuer URL")}
                    <Input
                      type="url"
                      required
                      value={oidcIssuer}
                      placeholder="https://id.example.org"
                      onChange={(event) => {
                        setOidcIssuer(event.target.value);
                        setOidcSaved(false);
                      }}
                    />
                  </label>
                  <label className="grid gap-1.5 text-sm font-medium">
                    {t("Client ID")}
                    <Input
                      required
                      value={oidcClientId}
                      onChange={(event) => {
                        setOidcClientId(event.target.value);
                        setOidcSaved(false);
                      }}
                    />
                  </label>
                  <label className="grid gap-1.5 text-sm font-medium">
                    {t("Client secret")}
                    <Input
                      type="password"
                      autoComplete="new-password"
                      value={oidcClientSecret}
                      placeholder={oidc.client_secret_set ? t("Leave blank to keep the saved secret.") : ""}
                      onChange={(event) => {
                        setOidcClientSecret(event.target.value);
                        setOidcSaved(false);
                      }}
                    />
                    {!oidc.client_secret_set && (
                      <span className="text-xs font-normal text-muted-foreground">{t("Required for a new OIDC configuration.")}</span>
                    )}
                  </label>
                  <label className="grid gap-1.5 text-sm font-medium">
                    {t("Redirect URL")}
                    <Input
                      type="url"
                      required
                      value={oidcRedirectUrl}
                      placeholder="https://graine.example.org/auth/oidc/callback"
                      onChange={(event) => {
                        setOidcRedirectUrl(event.target.value);
                        setOidcSaved(false);
                      }}
                    />
                  </label>
                  <label className="grid gap-1.5 text-sm font-medium">
                    {t("Allowed subjects")}
                    <textarea
                      className="min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      value={oidcAllowedSubjects}
                      placeholder={t("One subject ID per line. Leave empty to allow all provider users.")}
                      onChange={(event) => {
                        setOidcAllowedSubjects(event.target.value);
                        setOidcSaved(false);
                      }}
                    />
                  </label>
                  <SettingRow
                    label={t("Automatically redirect to OIDC")}
                    description={t("Skip the sign-in form and go directly to your identity provider.")}
                  >
                    <Toggle
                      label={t("Automatically redirect to OIDC")}
                      hideLabel
                      checked={oidcAutoRedirect}
                      onChange={(value) => {
                        setOidcAutoRedirect(value);
                        setOidcSaved(false);
                      }}
                      disabled={!settings.authentication.active.enabled || savingOidc}
                    />
                  </SettingRow>
                </div>
                {oidcError && <p role="alert" className="mt-3 text-sm text-destructive">{oidcError}</p>}
                {oidcSaved && <p role="status" className="mt-3 text-sm text-muted-foreground">{t("OIDC settings saved.")}</p>}
            </div>
            )}
          </Card>
          <Modal
            alert
            open={confirmNoAuth}
            onClose={() => {
              setConfirmNoAuth(false);
              if (!keepNoAuthSelection.current) {
                setAuthModeSelection(settings.authentication.active.mode);
              }
              keepNoAuthSelection.current = false;
            }}
            title={t("Disable authentication?")}
            description={t("Anyone who can reach Graine will be able to access the dashboard, change settings and trigger torrent deletions.")}
          >
            <div className="flex justify-end gap-2">
              <AlertCancel asChild>
                <Button variant="outline">{t("Cancel")}</Button>
              </AlertCancel>
              <Button
                variant="destructive"
                disabled={savingAuthMode}
                onClick={() => {
                  keepNoAuthSelection.current = true;
                  setConfirmNoAuth(false);
                }}
              >
                {t("Disable authentication")}
              </Button>
            </div>
          </Modal>
          {showLogout && (
            <div className="flex justify-start">
              <Button
                type="button"
                variant="ghost"
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                onClick={() => {
                  void fetch("/api/auth/logout", { method: "POST" }).finally(() => {
                    window.location.replace("/");
                  });
                }}
              >
                <LogOut size={16} />
                {t("Sign out")}
              </Button>
            </div>
          )}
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
            {t(settings.apply_locked ? "Read-only fixture" : "Unsaved changes")}
          </span>
          <Button type="button" variant="ghost" disabled={saving} onClick={discard}>
            {t("Discard")}
          </Button>
          <Button disabled={!valid || saving || savingAuthMode || savingOidc || settings.apply_locked || (authModeSelection === "oidc" && !oidcValid)} onClick={() => void save()}>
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
