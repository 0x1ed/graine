# graine

Graine manages completed qBittorrent torrents under a filesystem-wide storage limit. It ranks inode-linked torrent groups, protects recent seeds, removes eligible low-ranking groups when the disk fills up, and serves a web dashboard.

The Rust service handles the qBittorrent API, filesystem metadata, retention decisions, SQLite persistence and an hourly worker. Axum serves the API and compiled React frontend from the same process. The frontend uses React, TypeScript, Vite, Tailwind CSS and shadcn/ui.

## How it works

- Only **completed torrents** in `managed_categories` are managed. `<category>.cross` is automatically included.
- Torrents sharing a hardlinked file are grouped into **one cluster**, including cross-seeds. A cluster is the unit of ranking and eviction.
- **Cost** is the logical size of unique inodes whose hardlinks are all accounted for within the cluster. Files with external hardlinks are not considered reclaimable. Graine does not count the same file once per cross-seed.
- A cluster remains in **grace** while any original (non-cross-seed) has seeded for fewer than `grace_days`. If there are no originals, all members are considered. Grace clusters are not evicted.
- The order is grace protection first, then score. Score uses lifetime upload rate adjusted for inactivity, divided by reclaimable logical size. Zero-cost groups are never evicted.
- Graine uses `df` to determine overall filesystem occupancy. Above `high_watermark`, it evicts eligible groups, worst first, until projected usage reaches `low_watermark` or no more eligible groups remain.

**Storage caveat:** reclaimable *logical* bytes are not a promise of physical blocks freed. Hardlinks are deduplicated, but Btrfs reflinks, compression and snapshots can affect actual free space. The filesystem's occupancy is measured independently with `df`. Graine is designed for Linux with ext4 or Btrfs; ZFS-specific accounting is not implemented.

## Dashboard

- **Overview:** tracker net-upload history (total / regular / cross-seed), searchable ranking, per-cluster details and grace indicator.
- **Storage:** current usage and stacked category history (Radarr, Sonarr, Autobrr and unclassified).
- **Leaderboard:** up to 100 torrents for the selected period, including deleted torrents retained in SQLite. Rank changes compare with the previous run for *All time* or the first recorded baseline of the current week/month/year.
- **History:** scheduled, manual and command-line runs, including their outcome, duration and linked torrent deletions. The feed shows deletions, errors and storage warnings by default; enable All runs to include uneventful cycles. Older SQLite snapshots remain available as archived entries.

The interface follows the browser language (French or English) and light/dark preference. Its refresh icon **starts a management cycle**, not just a page reload; it disables while one is running. The automatic worker and manual action cannot overlap.

## Install with Docker Compose

A published image is available as `ghcr.io/0x7375/graine:latest` once the GitHub Actions publishing workflow has completed. See [`deploy/`](deploy/) for an example `compose.yaml` suitable for a Linux Docker or Podman host (including NixOS and UGREEN NAS devices with Docker support).

On the host:

1. Copy `deploy/compose.yaml` and `config.example.toml` into your chosen directory, naming the latter `config.toml`. Set `web_dir = "/opt/graine/web"` and `apply = false` for initial testing.
2. Adjust the qBittorrent URL, tracker groups, categories, and absolute `disk_path`. Torrent paths returned by qBittorrent must also exist inside Graine's container; preserve them with a read-only bind mount.
3. Set the qBittorrent password in Settings, or mount a password file at the configured `qbittorrent.password_file`.
4. Persist `/var/lib/graine` for SQLite. Use `apply = false` for dashboard-only operation. The refresh button reloads stored data without contacting qBittorrent.
5. Run `docker compose pull && docker compose up -d` and inspect `docker compose logs -f graine`.

The example uses Linux host networking so `127.0.0.1` can reach a local qBittorrent WebUI. A bridged container also works, but requires an accessible qBittorrent address, Axum listening on a container interface, and a published web port. See [`deploy/README.md`](deploy/README.md).

**Security:** `POST /api/run` can trigger *real torrent deletions* and has no application-level authentication. Never expose Graine to an untrusted network. Put it behind a protected reverse proxy or restrict access at the host/firewall level. A read-only volume mount does **not** stop Graine from asking qBittorrent to delete files through its API.

## Configuration

Copy [`config.example.toml`](config.example.toml) and adjust it. By default the executable reads `/etc/graine/config.toml`; override with `--config PATH`. Set the qBittorrent password in Settings, or specify `qbittorrent.password_file` to manage it externally. The UI password is stored in SQLite with owner-only database permissions and is never returned by the API. Database backups include the saved password. Keep the settings API restricted to trusted users.

| Option | Meaning |
| --- | --- |
| `qbittorrent.address` | qBittorrent WebUI base URL |
| `qbittorrent.username` | qBittorrent WebUI username |
| `disk_path` | Filesystem containing the torrent data; absolute paths must agree with qBittorrent |
| `managed_categories` | Managed categories, automatically including `.cross` variants |
| `trackers` | Display groups with a name and announce hosts |
| `theme` | Initial theme: `system`, `light` or `dark` |
| `hide_public_trackers` | Initially hide the Public group; default false |
| `high_watermark` / `low_watermark` | Begin eviction above the high threshold, target the low threshold |
| `grace_days` | Seeding grace period for original torrents |
| `interval_seconds` | Worker frequency; default **3600** seconds |
| `apply` | Enable scheduled runs, real deletions and webhook provisioning; default true |
| `webhook_address` | Graine base URL as seen by connected services |
| `[autobrr]`, `[sonarr]`, `[radarr]` | Optional integration addresses and API key files |
| `database_path` | Persistent SQLite database path |
| `listen` / `web_dir` | Axum bind address and compiled React directory |
| `fixture_path` | Optional local JSON fixture; always read-only, never connects to qBittorrent |

```sh
# Continuous service
./target/release/graine --config ./config.toml

# Run one management cycle
./target/release/graine --config ./config.toml --once

# Preview once, with apply = false in the configuration
./target/release/graine --config ./config.toml --once
```

### SQLite and backups

Graine keeps analytics, torrent history, execution history, ranking baselines, and the most recent dashboard in one SQLite database. No JSON/JSONL import is performed by current versions. Removed torrents remain in historical leaderboard data.

For a consistent backup, use SQLite's online backup command. This works while the service is running:

```sh
sqlite3 /var/lib/graine/graine.sqlite3 ".backup '/path/you/can/write/graine-backup.sqlite3'"
```

Do not copy only a live `.sqlite3` file while WAL transactions may be pending. Do not commit your database, credentials, downloaded data or torrent names to a public repository.

## Local development

Copy `config.example.toml` to `config.dev.toml` if needed. Set `apply = false`, `disk_path = "./fixtures/disk"` and `database_path = "./data/dev.sqlite3"` before starting the backend.

Use the Nix development shell, or install Rust, Node.js, pnpm and Watchexec yourself:

```sh
nix develop
pnpm --dir web install
make backend-dev    # terminal 1: Axum on http://127.0.0.1:3000
make frontend-dev   # terminal 2: Vite on http://localhost:5173
```

The backend serves the copied database without contacting qBittorrent. The refresh button reloads the snapshot instead of starting management. Vite proxies `/api` requests to Axum. `make back` and `make front` are aliases for the development targets.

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

For deployment, the [Dockerfile](Dockerfile) builds both the frontend and Rust binary; Node.js is **not** required in the runtime image. GitHub Actions publishes Docker images to GHCR on pushes to `main` and version tags. Commit **both** `Cargo.lock` and `web/pnpm-lock.yaml` for reproducible builds. Nix can also provide the development shell; the OCI image is the primary deployment artifact.

## API

| Endpoint | Function |
| --- | --- |
| `GET /api/health` | Health check |
| `GET /api/dashboard` | Latest dashboard payload |
| `GET /api/run/status` | Worker activity and last result |
| `POST /api/run` | Start a manual cycle; `202` accepted or `409` if one is running |
| `GET /api/runs?limit=30&before=ID&filter=all` | Paginated run history; filters: `activity`, `all`, `deletions`, `errors` |

Page loads do not start a management cycle. Only the scheduled worker, `--once`, or `POST /api/run` can do so.

## Acquisition webhooks

Graine records acquisition metadata prospectively. It does not import Autobrr history,
parse release names or query indexers. Configure the following webhooks on the same
trusted network as Graine. The examples assume Graine listens on port 3000 on the
same host; use a reachable private address if services are in separate containers.

### Automatic setup

Open Settings → Integrations and select qBittorrent, Autobrr, Sonarr or Radarr. Enter the connection settings and use Test connection to inspect them without saving. Autobrr selects enabled filters with an enabled qBittorrent action; change the selection if needed. Use the shared Save changes button at the bottom of Settings. Connect installs only Graine-owned actions or notifications using the saved settings. The global Apply changes switch must be on for remote writes.

For declarative setup, configure `[autobrr]`, `[sonarr]`, `[radarr]` with `address` and `api_key_file`. Autobrr needs `filters:read` and `filters:write`; Sonarr and Radarr use their normal API keys. When apply is enabled, configured integrations are reconciled on startup. Set the top-level `webhook_address` if the default `http://127.0.0.1:3000` is not reachable by the services. Optional `autobrr.filter_ids` overrides automatic selection.

The API keys entered through Settings are stored in SQLite; externally configured key files take precedence. Addresses and filter selections changed in the UI last until restart, like other runtime settings. Remote webhooks persist; disconnect removes Graine-owned webhooks. File-configured integrations reconnect on restart. Test connection reads remote configuration; it does not prove that the remote service can deliver a webhook. The last acquisition timestamp reflects actual recorded data.

### Autobrr (manual setup)

For each direct-download filter, keep the qBittorrent action and add a webhook
POST action pointing to `http://127.0.0.1:3000/api/webhooks/autobrr`.
Copy the JSON template in [deploy/autobrr-webhook.json.tmpl](deploy/autobrr-webhook.json.tmpl)
into the webhook body. Set the content type to `application/json`. Do not add it to
cross-seed filters. Check an actual acquisition to ensure Autobrr supplies a
nonempty torrent hash; missing hashes are rejected, not inferred from names.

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
A minimum of five samples per value is required to highlight the best mean net upload.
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

The configuration file provides the initial settings at every process start. Changes
in Settings are effective until Graine restarts; Theme and Hide public trackers apply
immediately, while management changes are saved together. Reloading the browser does
not reset these values. The listen address is configured only in the configuration file. Reset rereads the configuration file and discards runtime settings changes. It preserves the saved password and tracker groups. Changes to the listen address, database and frontend paths, and fixture mode require a process restart.
The qBittorrent password and UI-created tracker groups are persisted in SQLite;
file-defined groups and `qbittorrent.password_file` take precedence. With `apply = false`, scheduled runs and remote webhook changes are disabled. Fixtures never modify external services. Restrict the UI and write endpoints to trusted administrators;
changing the qBittorrent address can redirect the configured credentials.

### Local development

Stop the local backend before `make sync`, which copies a consistent SQLite backup
from the server, including recorded acquisitions, aliases and saved credentials. Run `make back` and
`make front` to view the copy. No connection to Autobrr is required.
Use `make fixture-run` and `make fixture-backend-dev` for synthetic data.
