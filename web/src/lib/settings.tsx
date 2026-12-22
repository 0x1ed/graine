import { createContext } from "react";

export type TrackerRow = { host: string; alias: string; configured: boolean };
export type TrackerSettingsData = { rows: TrackerRow[]; groups: Record<string, string[]> };
export type Theme = "system" | "light" | "dark";
export type Palette = "ink" | "plum";
export type TrackerChange = { hosts: string[]; alias: string; split: boolean };
export type Preferences = {
  palette?: Palette;
  tracker_changes?: TrackerChange[];
  theme?: Theme | null;
  hide_public_trackers?: boolean | null;
  apply?: boolean | null;
  interval_seconds?: number | null;
  grace_days?: number | null;
  high_watermark?: number | null;
  low_watermark?: number | null;
  managed_categories?: string[] | null;
  qbittorrent_address?: string | null;
  username?: string | null;
  disk_path?: string | null;
  password?: string;
  reset?: boolean;
  webhook_address?: string;
  integrations?: Partial<Record<IntegrationName, IntegrationDraft>>;
  auth?: AuthSettings;
  use_config_auth?: boolean;
};
export const INTEGRATIONS = ["autobrr", "sonarr", "radarr"] as const;
export type IntegrationName = (typeof INTEGRATIONS)[number];
export type IntegrationDraft = { address: string; api_key: string; filter_ids: number[] | null };
export const SERVICE_LABELS = {
  qbittorrent: "qBittorrent",
  autobrr: "Autobrr",
  sonarr: "Sonarr",
  radarr: "Radarr",
} as const;
export type ServiceName = keyof typeof SERVICE_LABELS;
export const validAddress = (address: string) => /^https?:\/\/[^\s]+$/.test(address.trim());
export function integrationDrafts(settings: SettingsData): Record<IntegrationName, IntegrationDraft> {
  return Object.fromEntries(
    INTEGRATIONS.map((name) => [
      name,
      {
        address: settings.integrations[name].address,
        api_key: "",
        filter_ids: settings.integrations[name].filter_ids,
      },
    ]),
  ) as Record<IntegrationName, IntegrationDraft>;
}
export type IntegrationConfig = {
  address: string;
  key_locked: boolean;
  key_set: boolean;
  last_received_at: number | null;
  filter_ids: number[] | null;
};
export type IntegrationReport = {
  connected: boolean | number;
  callback: string;
  filters?: { id: number; name: string; selected: boolean; connected: boolean }[];
};
export type ConnectionStatus = {
  state: "idle" | "unconfigured" | "checking" | "ok" | "error";
  report?: IntegrationReport;
  error?: string;
};
export const SERVICE_NAMES = Object.keys(SERVICE_LABELS) as ServiceName[];
export const ConnectionContext = createContext<{
  statuses: Partial<Record<ServiceName, ConnectionStatus>>;
  check: (name: ServiceName, url: string, body?: unknown) => Promise<boolean>;
  invalidate: (name: ServiceName) => void;
}>({ statuses: {}, check: async () => false, invalidate: () => {} });

export type AuthSettings = {
  enabled: boolean;
  session_secret_file: string | null;
  cookie_secure: boolean;
  local: { username: string; password_file: string } | null;
  oidc: {
    issuer_url: string;
    client_id: string;
    client_secret_file: string;
    redirect_url: string;
    allowed_subjects: string[];
  } | null;
};
export type AuthSettingsStatus = {
  override: boolean;
  active: { enabled: boolean; local_enabled: boolean; oidc_enabled: boolean };
  config: AuthSettings;
};
export type SettingsData = {
  integrations: Record<IntegrationName, IntegrationConfig>;
  authentication: AuthSettingsStatus;
  webhook_address: string;
  theme: Theme;
  palette: Palette;
  hide_public_trackers: boolean;
  available_categories: string[];
  apply_locked: boolean;
  password_locked: boolean;
  password_set: boolean;
  management: {
    qbittorrent_address: string;
    username: string;
    disk_path: string;
    apply: boolean;
    interval_seconds: number;
    grace_days: number;
    high_watermark: number;
    low_watermark: number;
    managed_categories: string[];
  };
};
export const Appearance = createContext<{
  theme: Theme;
  setTheme: (v: Theme) => void;
  palette: Palette;
  setPalette: (v: Palette) => void;
  panel: string;
  setPanel: (v: string) => void;
  discard: () => void;
  setDirty: (v: boolean) => void;
} | null>(null);
