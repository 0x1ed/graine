# graine — contributor guidance

## Overview

Graine is a Rust service with an Axum API and React dashboard. Rust is the source of truth for qBittorrent management, ranking, filesystem metadata and SQLite persistence. The frontend renders Rust-provided data and does not implement domain calculations. Tracker aliases and display groups are applied on read, never to eviction decisions.

## Source layout

- `src/config.rs`: TOML schema, validation, tracker/category matching.
- `src/model.rs`: domain and serialized API types; maintain compatibility with stored SQLite JSON.
- `src/qbittorrent.rs`: HTTP integration and read-only local fixture mode.
- `src/storage.rs`: filesystem metadata, hardlink clustering and score.
- `src/autobrr.rs`: acquisition webhooks, freeleech and seven-day observations.
- `src/analytics.rs`: persisted counters and time-period statistics.
- `src/engine.rs`: one management cycle, grace, ranking and eviction decisions.
- `src/db.rs`: SQLite schema, run records and history pagination.
- `src/dashboard.rs`: Rust-domain-to-dashboard serialization.
- `src/server.rs`: Axum endpoints, worker scheduling and frontend serving.
- `web/src/`: React dashboard, translation and design system.
- `deploy/`: portable Docker Compose example.

## Retention rules

1. Manage only completed torrents in configured categories (including `.cross` variants).
2. Group all torrents sharing inodes; deletion is **per cluster** and must account for cross-seeds sharing hardlinks.
3. Cost is the **logical size** of uniquely reclaimable inodes, excluding data with external hardlinks. Never count the same inode multiple times. `df` is used separately to observe filesystem usage and watermarks, not to attribute a per-torrent deletion size.
4. Grace protection applies to originals; use all members only if no original exists. The least-seeded anchor determines the remaining grace period.
5. Best-first order: grace, then score. Eviction proceeds in reverse order, skipping grace and zero-cost clusters.
6. The score sums each torrent's uploaded bytes / max(seeding days, 1) weighted by `1/(1+inactive_days/7)` and divides by cluster cost. Preserve this unless a feature explicitly requires change.
7. `apply = false` and fixture mode must never issue deletion commands or provision remote webhooks. Explicit previews do not persist transfer analytics. Incoming acquisition webhooks may write local data. Fixture files must stay within its local disk root.
8. Scheduled and manually triggered runs share a single execution guard; the default interval is 3600 seconds.

## Data and UI

- SQLite owns analytics, events, disk history, deletion batches, management runs, period baselines and the latest dashboard. Do **not** re-add JSON/JSONL import logic.
- Acquisition metadata comes only from live webhooks. Never backfill it from release history or parse names. Match by hash and addition time; missing freeleech means normal.
- Historical SQLite records may lack newer optional fields. Preserve deserialization aliases/defaults for compatible versions.
- Keep user-visible copy minimal. The views are Overview, Storage, Leaderboard, History, Autobrr and Settings. Ranking is a cluster table; Leaderboard is a per-torrent table capped at 100 rows; History defaults to errors and deletions, with an All runs switch.
- Grace status in Ranking must use the engine's actual grace decision. Details should show individual members and cross-seeds but never imply separate reclaimable sizes for hardlinked copies.
- UI follows the browser's French/English language, with dates in day/month/year format and a muted green light/dark theme. Do not introduce unrelated new explanatory copy or change the style system without request.

## Development / verification

- `nix develop` provides Rust, pnpm, Node.js, SQLite and Watchexec; `make backend-dev` and `make frontend-dev` start the separate local dev servers.
- `config.dev.toml` sets `apply = false` and points at local data. Refresh only reloads stored data in this mode. `make fixture-run` is read-only against external services and uses real local hardlinks.
- `make check` runs Rust format, check, tests, Clippy, and TypeScript checks; `make build` builds Vite and the release binary.
- Avoid production qBittorrent tests. New sqlite migrations must be additive and non-destructive. The source lockfiles (`Cargo.lock`, `web/pnpm-lock.yaml`) must be retained in Git.
- `POST /api/run` can delete torrents and has no authentication. Documentation must require a trusted network or access control at the reverse proxy.

## Frontend design

- Localize every user-facing string in English and French through `web/src/lib/i18n.ts`, including accessible names, tooltips, validation and empty states. Use locale-aware formatting and plural forms.
- Use the same labeled filter component across views. Show short option lists inline when they fit and use a select for longer lists or narrow layouts. Keep the Autobrr criteria in a single scrollable row.
- For the redesign, use a flat desktop sidebar with disk usage at the bottom. Keep the Overview chart legend on the right when space permits. Use Ink Green by default and offer Plum. Keep layout controls out of the product.
- Show each page title once. Section headings should identify distinct content. Keep appearance controls in Settings.

- Start each view with its title and relevant actions on one line. Keep filters next to the results they affect. Avoid subtitles that repeat labels, decorative cards and nested panels.
- Use the shared shadcn/ui primitives in `web/src/components/ui`. Add missing controls there with Radix behavior where appropriate. Share page headers, filter bars, table controls and settings rows across features. Extend variants before adding local overrides.
- Use Tailwind spacing in 4 px steps, 8 px between related controls and 16–24 px between groups. Default to 14 px body text, 12 px metadata, 20 px page titles and 32 px desktop controls. Use Lucide icons with accessible names for icon-only actions.
- Separate mode (system/light/dark) from the full theme palette. Default to neutral near-black or white surfaces with soft green actions. A theme sets the tones of the entire UI, including backgrounds, panels, menus, borders, text and interactive states. Define semantic tokens centrally for surfaces, text, borders, actions, selection, focus, charts and status. No literal palette colors in views. Changing themes must preserve success, warning, error and destructive meanings.
- Use compact tables with aligned headers, right-aligned tabular numbers and stable units. Prioritize names and decision-critical values on mobile. Keep overflow within the table and secondary details in an expandable row or sheet.
- Use shared AlertDialog confirmations for destructive actions. Name the action and its scope. Support keyboard navigation, visible focus, Escape and focus restoration. Pair status colors with text or accessible icons. Never hide essential information behind hover.
- Check changed views in French and English, light and dark, at phone and desktop widths. Verify long names, empty/loading/error states, keyboard use and contrast. Test alternate themes once available.
