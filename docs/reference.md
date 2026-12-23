# Graine reference

## How it works

- Only **completed torrents** in `managed_categories` are managed. `<category>.cross` is automatically included.
- Torrents sharing a hardlinked file are grouped into **one cluster**, including cross-seeds. A cluster is the unit of ranking and eviction.
- **Cost** is the logical size of unique inodes whose hardlinks are all accounted for within the cluster. Files with external hardlinks are not considered reclaimable. Graine does not count the same file once per cross-seed.
- A cluster remains in **grace** while any original (non-cross-seed) has seeded for fewer than `grace_days`. If there are no originals, all members are considered. Grace clusters are not evicted.
- The order is grace protection first, then score. Score sums each member's lifetime uploaded bytes discounted by `1 + inactive_days / 30`, then divides by reclaimable logical size. Seeding duration affects grace only, not score. Zero-cost groups are never evicted.
- Graine uses `df` to determine overall filesystem occupancy. Above `high_watermark`, it evicts eligible groups, worst first, until projected usage reaches `low_watermark` or no more eligible groups remain.

**Storage caveat:** reclaimable *logical* bytes are not a promise of physical blocks freed. Hardlinks are deduplicated, but Btrfs reflinks, compression and snapshots can affect actual free space. The filesystem's occupancy is measured independently with `df`. Graine is designed for Linux with ext4 or Btrfs; ZFS-specific accounting is not implemented.

## Dashboard

- **Overview:** tracker net-upload history (total / regular / cross-seed), searchable ranking, per-cluster details and grace indicator.
- **Storage:** current usage and stacked category history (Radarr, Sonarr, Autobrr and unclassified).
- **Leaderboard:** up to 100 torrents for the selected period, including deleted torrents retained in SQLite. Rank changes compare with the previous run for *All time* or the first recorded baseline of the current week/month/year.
- **History:** scheduled, manual and command-line runs, including their outcome, duration and linked torrent deletions. The feed shows deletions, errors and storage warnings by default; enable All runs to include uneventful cycles. Older SQLite snapshots remain available as archived entries.

- **Autobrr** compares seven-day net upload by tracker and release attributes.
- **Settings** groups integrations, management, trackers and appearance. Save changes applies pending edits across all four panels. Discard cancels them.

The interface follows the browser language (French or English). With `apply = true`, the refresh icon starts a management cycle. With `apply = false` it reloads stored data. Fixture runs use synthetic data only.

## Configuration

Copy [`config.example.toml`](../config.example.toml) and adjust it. By default the executable reads `/etc/graine/config.toml`; override with `--config PATH`. Set the qBittorrent password in Settings, or specify `qbittorrent.password_file` to manage it externally. The UI password is stored in SQLite with owner-only database permissions and is never returned by the API. Database backups include the saved password. Keep the settings API restricted to trusted users.

| Option | Meaning |
| --- | --- |
| `qbittorrent.address` | qBittorrent WebUI base URL |
| `qbittorrent.username` | qBittorrent WebUI username |
| `disk_path` | Filesystem containing the torrent data; absolute paths must agree with qBittorrent |
| `managed_categories` | Managed categories, automatically including `.cross` variants |
| `trackers` | Display groups with a name and announce hosts |
| `palette` | Ink Green (`ink`, default) or `plum` |
| `theme` | Initial mode: `system`, `light` or `dark` |
| `hide_public_trackers` | Initially hide the Public group; default false |
| `high_watermark` / `low_watermark` | Begin eviction above the high threshold, target the low threshold |
| `grace_days` | Seeding grace period for original torrents; default **3** days |
| `interval_seconds` | Worker frequency; default **3600** seconds |
| `apply` | Enable scheduled runs, real deletions and webhook provisioning; default true |
| `webhook_address` | Graine base URL as seen by connected services |
| `[autobrr]`, `[sonarr]`, `[radarr]` | Optional integration addresses and API key files |
| `database_path` | Persistent SQLite database path |
| `listen` / `web_dir` | Axum bind address and compiled React directory |
| `[auth]` | Dashboard authentication (enabled by default), with optional mode, OIDC and external secret files |
| `auth.mode` | Optional `local`, `oidc` or `none`; when set, overrides the saved Settings mode on startup |
| `fixture_path` | Optional local JSON fixture; always read-only, never connects to qBittorrent |

```sh
# Continuous service
./target/release/graine --config ./config.toml

# Run one management cycle
./target/release/graine --config ./config.toml --once

# Preview once, with apply = false in the configuration
./target/release/graine --config ./config.toml --once
```


### Authentication

Authentication is enabled by default. On the first startup, Graine creates a local administrator account named `admin`, generates a random password, and prints the username and password in the startup log. This happens only once: the password is stored as a salted PBKDF2 hash in SQLite and is never logged again. Sign in through the normal login page and change the password in **Settings → Authentication**. The new password must be at least 12 characters.

The SQLite database stores the session-signing secret when `session_secret_file` is not configured. OIDC settings saved through the GUI and the OIDC client secret are also stored in SQLite. Keep the database and its backups private; it contains the password hash, session secret and provider credentials. You can optionally set `session_secret_file` to an external persistent secret file. If `[auth.local]` is configured, its password file is imported when the local account is first created; after that, the SQLite account is authoritative.

Set `enabled = false` in the `[auth]` table to disable authentication explicitly (useful for local development). Because local development may use a copy of the server database, this setting in `config.toml` is authoritative; legacy authentication Settings overrides in SQLite are discarded on startup. `/api/health` and inbound `/api/webhooks/*` acquisition endpoints remain public. Dashboard and API routes require a valid session in Local and OpenID Connect modes; selecting None makes them public.

Authentication policy, cookie behavior and deployment-specific secret-file paths remain in `config.toml`. Configure the OIDC provider in **Settings → Authentication**: issuer URL, client ID, client secret, callback URL and optional allowed subject IDs. The client secret is write-only and is never returned to the browser. The first save creates a SQLite override that takes precedence over `[auth.oidc]` in `config.toml`. The selected authentication method is stored in SQLite and defaults to **Local**. Set `mode = "local"`, `"oidc"`, or `"none"` in `[auth]` to make the configuration file authoritative on every startup; this overrides the mode saved through Settings. When `mode` is omitted, the saved Settings selection is preserved. Selecting **None** makes the dashboard public.

Sessions use signed, HTTP-only, SameSite=Lax cookies with a 12-hour lifetime. `cookie_secure` defaults to true and should stay enabled behind HTTPS; disable it only for local HTTP development.

An OIDC provider can be supplied in `[auth.oidc]` for file-based configuration. Set `mode = "oidc"` in `[auth]` to select it declaratively; this also avoids needing an initial local login. The client secret is read from `client_secret_file`. When `[auth.oidc]` is present, its settings and `client_secret_file` take precedence over any OIDC settings previously saved through Settings. The saved SQLite settings are used only when `[auth.oidc]` is not configured. When **OpenID Connect** is selected, local password login is disabled and hidden. Automatic redirection to the provider is controlled by `auto_redirect` and is off by default. When enabled, Graine starts the normal interactive OIDC flow for unauthenticated visitors; otherwise, the **Continue with OIDC** button is shown. OIDC uses authorization code flow with PKCE and validates the ID token signature, issuer, audience, expiry, state and nonce. RS256, ES256 and EdDSA signing keys are supported.

For an OIDC provider that allows multiple users, set `allowed_subjects` to the permitted subject IDs or enforce access restrictions at the provider. An empty list trusts any account authenticated by the configured issuer. Register `redirect_url` exactly as `https://your-graine-host/auth/oidc/callback` in the provider. Pocket ID works as an OIDC issuer; create a dedicated client for Graine and use the issuer URL advertised by its OpenID discovery document. Do not reuse another application's client credentials.

```toml
[auth]
enabled = true
mode = "oidc" # Optional: local, oidc or none.
cookie_secure = true
# session_secret_file = "/run/secrets/graine-session-secret"

[auth.oidc]
issuer_url = "https://id.example.org"
client_id = "graine"
client_secret_file = "/run/secrets/graine-oidc-client-secret"
redirect_url = "https://graine.example.org/auth/oidc/callback"
auto_redirect = false
allowed_subjects = ["your-provider-subject"]
```

Generate an optional external session secret with `openssl rand -base64 48`. Keep secret files readable only by the Graine process. An external reverse-proxy SSO layer can remain enabled; when automatic redirection is enabled, an existing provider session is reused by the normal OIDC authorization flow.

### SQLite and backups

Graine keeps analytics, torrent history, execution history, ranking baselines, and the most recent dashboard in one SQLite database. No JSON/JSONL import is performed by current versions. Removed torrents remain in historical leaderboard data.

For a consistent backup, use SQLite's online backup command. This works while the service is running:

```sh
sqlite3 /var/lib/graine/graine.sqlite3 ".backup '/path/you/can/write/graine-backup.sqlite3'"
```

Do not copy only a live `.sqlite3` file while WAL transactions may be pending. Do not commit your database, credentials, downloaded data or torrent names to a public repository.

## Local development

Copy `config.example.toml` to `config.dev.toml` if needed. Set `apply = false`, `disk_path = "./fixtures/disk"` and `database_path = "./data/dev.sqlite3"` before starting the backend. Set `enabled = false` in the `[auth]` table in `config.dev.toml` to keep local development unauthenticated even when the copied SQLite database contains the server's authentication Settings override. This explicit file setting takes precedence over that database override; simply leaving out `[auth]` enables authentication by default.

Use the project's development shell, or install Rust, Node.js, pnpm and Watchexec yourself:

```sh
nix develop
pnpm --dir web install
make backend-dev    # terminal 1: Axum on http://127.0.0.1:3000
make frontend-dev   # terminal 2: Vite on http://localhost:5173
```

With `apply = false`, the backend is dashboard-only: it serves the saved SQLite snapshot and does not start a management cycle. This is the mode to use when you only have a database copy; page loads and Refresh do not need the download or media files. **Do not use `--once` or `POST /api/run` for UI-only testing**—both run management and need the configured filesystem to be present. The copied database must contain a `latest_dashboard` snapshot, and any deletion icons can only appear for statuses already recorded in that snapshot. Vite proxies `/api` requests to Axum. `make back` and `make front` are aliases for the development targets.

For **realistic dashboard data**, stop the local backend and run `make sync` (defaults to `naitoh:/var/lib/graine/graine.sqlite3`; override `GRAINE_HOST` and `GRAINE_DB` as needed). The target uses SQLite `.backup` over SSH, checks the local copy, and replaces `data/dev.sqlite3`. It may prompt for remote sudo. Start `make back` and `make front` afterwards. No live API or filesystem mount is needed to view cached data. Keep the tracker mappings in `config.dev.toml` consistent with the server.

For **UI demos and retention tests**, generate a complete synthetic dataset:

```sh
make fixture-run          # regenerate 90 groups / 201 torrents, history and isolated SQLite; runs --once
make fixture-backend-dev  # serve the synthetic dashboard at localhost:3000 (terminal 1)
make frontend-dev         # Vite frontend at localhost:5173 (terminal 2)
```

The generator (`scripts/generate-fixtures.py`) and `make fixture-check` use only Python's standard library. It creates invented media titles and tracker counters, single/multi-torrent groups, multiple cross-seeds, multi-file torrents, external hardlinks, grace-protected groups, incomplete/unmanaged torrents, historical uploads, disk usage, failed runs and deletion batches. Actual local hardlinks exercise the inode logic. Media files are sparse (large logical sizes, minimal disk use); **the figures are fictional and are not physical space measurements**. It writes only to `fixtures/disk/demo/`, the ignored `fixtures/qbittorrent.generated.json` and the separate `data/fixture.sqlite3`. Regeneration replaces these generated files; it does not touch `data/dev.sqlite3` or production data.

Fixture mode never contacts qBittorrent and refuses deletion. Do not use SSHFS to test hardlinks or inode accounting: its inode/link metadata may not match the server filesystem.

## Build and checks

```sh
make check             # formatting, cargo check/test/clippy and TypeScript
make build             # Vite production build and cargo release build
```

For deployment, the [Dockerfile](../Dockerfile) builds both the frontend and Rust binary; Node.js is **not** required in the runtime image. GitHub Actions publishes Docker images to GHCR on pushes to `main` and version tags. Commit **both** `Cargo.lock` and `web/pnpm-lock.yaml` for reproducible builds. Nix can also provide the development shell; the OCI image is the primary deployment artifact.

## API

| Endpoint | Function |
| --- | --- |
| `GET /api/health` | Public health check |
| `GET /api/auth/status` | Authentication status |
| `POST /api/auth/login` / `POST /api/auth/logout` | Local sign-in and sign-out |
| `POST /api/auth/password` | Change the signed-in local account password |
| `POST /api/auth/mode` | Select Local, OIDC or None authentication |
| `GET /auth/oidc/start` / `GET /auth/oidc/callback` | OIDC authorization flow |
| `GET /api/dashboard` | Latest dashboard payload |
| `GET /api/run/status` | Worker activity and last result |
| `POST /api/run` | Start a manual cycle; `202` accepted or `409` if one is running |
| `GET /api/runs?limit=30&before=ID&filter=all&search=...` | Paginated run history; filters: `activity`, `all`, `deletions`, `errors`; search matches cluster or torrent names before pagination |

Page loads do not start a management cycle. Only the scheduled worker, `--once`, or `POST /api/run` can do so.

## Acquisition webhooks

Graine records acquisition metadata prospectively. It does not import Autobrr history,
parse release names or query indexers. Configure the following webhooks on the same
trusted network as Graine. The examples assume Graine listens on port 3000 on the
same host; use a reachable private address if services are in separate containers.

### Automatic setup

Open Settings → Integrations and select qBittorrent, Autobrr, Sonarr or Radarr. Enter the connection settings and use Test connection to inspect them without saving. Autobrr selects enabled filters with an enabled qBittorrent action; change the selection if needed. Select Save changes when finished. Connect installs only Graine-owned actions or notifications using the saved settings. The global Apply changes switch must be on for remote writes.

For declarative setup, configure `[autobrr]`, `[sonarr]`, `[radarr]` with `address` and `api_key_file`. Autobrr needs `filters:read` and `filters:write`; Sonarr and Radarr use their normal API keys. When apply is enabled, configured integrations are reconciled on startup. Set the top-level `webhook_address` if the default `http://127.0.0.1:3000` is not reachable by the services. Optional `autobrr.filter_ids` overrides automatic selection.

The API keys entered through Settings are stored in SQLite; externally configured key files take precedence. Addresses and filter selections changed in the UI last until restart, like other runtime settings. Remote webhooks persist; disconnect removes Graine-owned webhooks. File-configured integrations reconnect on restart. Test connection reads remote configuration; it does not prove that the remote service can deliver a webhook. The last acquisition timestamp reflects actual recorded data.

### Autobrr (manual setup)

For each direct-download filter, keep the qBittorrent action and add a webhook
POST action pointing to `http://127.0.0.1:3000/api/webhooks/autobrr`.
Copy the JSON template in [deploy/autobrr-webhook.json.tmpl](../deploy/autobrr-webhook.json.tmpl)
into the webhook body. Set the content type to `application/json`. Do not add it to
cross-seed filters. Check an actual acquisition to ensure Autobrr supplies a
nonempty torrent hash; missing hashes are rejected, not inferred from names.

The template also sends a broad set of non-sensitive release attributes under
`metadata`, including audio details, artists, record labels, log/CUE availability,
container, categories, tags, release identifiers, filter name and parsed title.
Graine stores this metadata with each acquisition even when no current report uses it.
Credentials and potentially secret-bearing URLs, cookies, raw torrent bytes and
temporary file paths are deliberately excluded.

The Autobrr report has separate **TV & Movies**, **Music** and **Books** views.
Each view exposes criteria relevant to that type. Releases are classified from
their Autobrr category, filter name and media-specific metadata; unrelated or
unclassifiable releases are not mixed into those views. Each report measures net
upload during the first seven days after qBittorrent adds the torrent, and only
appears once that observation is available.

When adding new Autobrr filters, make sure they have a qBittorrent action and are
selected in Settings → Integrations. Reconnect them so Graine's webhook action is
installed or updated with the current template. Metadata collection is prospective:
older acquisitions cannot be enriched after the fact.

### Sonarr and Radarr (manual setup)

In Settings → Connect, create a Webhook with only On Grab enabled. Use
`http://127.0.0.1:3000/api/webhooks/sonarr` or
`http://127.0.0.1:3000/api/webhooks/radarr` respectively. The default JSON payload
is used. Non-qBittorrent downloads are ignored.

API keys are optional when installing webhooks manually.
Incoming webhooks are accepted even when apply = false. Do not expose write endpoints to the public internet;
restrict them to trusted services using network or reverse-proxy access control.

### Accounting and statistics

The normal management cycle confirms acquisitions using exact hashes and qBittorrent's
addition timestamp (within ten minutes of webhook receipt). No historical metadata
is reconstructed. Missing freeleech information means normal download cost. Reported
partial discounts reduce the credited download cost; actual transfer counters and
existing eviction scoring remain unchanged. Autobrr comparisons use only confirmed
direct acquisitions with a recorded observation near the seven-day cutoff (within a
management interval). If that observation is missed, the result stays unavailable.
The trimmed mean excludes 5% of the weight at each end of the sorted sample, with fractional weights at the boundaries. The distribution shows the full range and middle 50%. The trend line only connects groups with at least five observations.
The old history-import tables remain untouched but are no longer used.

### Trackers

Public torrents identified by qBittorrent are grouped under Public. Other torrents
are attributed once, to their alphabetically first announce host, grouped by registered
domain unless a configured group or alias overrides it. The announce hosts are cached
per acquisition. `[[trackers]]` defines display groups only.
Use Settings to merge, split or rename private tracker groups, or define `[[trackers]]` in the configuration file. File-defined groups take precedence over UI aliases. Aliases, grouping and visibility are applied to
stored data when the dashboard is read, independently of management. Hover a tracker
label to see its announce domains, without passkeys. For records without a private flag, the bundled public tracker domain list supplies a fallback. Explicit privacy flags always win. Unknown domains retain their existing attribution. Privacy and announce domains are collected during normal
management runs. The dashboard reads stored records and does not query qBittorrent.

```toml
hide_public_trackers = false
theme = "system"

[[trackers]]
name = "Example"
hosts = ["tracker.example.org", "announce.example.net"]
```

Appearance changes preview immediately. Use **Save changes** to apply appearance,
tracker and management edits together. **Discard** restores the previous settings.
Saved runtime preferences survive browser reloads. Graine reads them from the
configuration file on restart, so set `theme` and `palette` there for lasting defaults.
**Reset settings** rereads the file and preserves the saved password and tracker groups.
Changes to the listen address, database and frontend paths, fixture mode, and `[auth]` credentials require a process restart.
The qBittorrent password and UI-created tracker groups are persisted in SQLite;
file-defined groups and `qbittorrent.password_file` take precedence. With `apply = false`, scheduled runs and remote webhook changes are disabled. Fixtures never modify external services. Restrict the UI and write endpoints to trusted administrators;
changing the qBittorrent address can redirect the configured credentials.

### Local development

Stop the local backend before `make sync`, which copies a consistent SQLite backup
from the server, including recorded acquisitions, aliases and saved credentials. Run `make back` and
`make front` to view the copy. No connection to Autobrr is required.
Use `make fixture-run` and `make fixture-backend-dev` for synthetic data.
