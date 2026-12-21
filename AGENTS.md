# Graine — contributor notes

## Purpose

Graine is a qBittorrent retention manager for ratio-focused libraries. The goal is to keep clusters that earn the most upload for the reclaimable storage they occupy, then make room by removing lower-yield clusters only when disk pressure requires it. Do not treat it as a generic age-based torrent cleaner.

Rust owns qBittorrent management, filesystem accounting, ranking and SQLite persistence. The React frontend displays Rust-provided results; keep domain calculations out of the frontend.

## Retention behaviour

1. Manage only completed torrents in configured categories; `.cross` variants are included automatically.
2. Group torrents that share file inodes. A cluster, including its cross-seeds, is the unit of ranking and deletion.
3. Cluster cost is the logical size of unique inodes whose hardlinks are all accounted for inside the cluster. Count each inode once. Files with external hardlinks are not reclaimable by deleting that cluster.
4. Grace protects a cluster while any original (non-cross-seed) has seeded for less than `grace_days). If there are no originals, consider all members. The least-seeded original determines the remaining grace.
5. Higher scores are kept first. The current score is the sum of each member's lifetime uploaded bytes discounted by `1 + inactive_days / 30`, divided by the cluster's reclaimable logical bytes. Seeding duration affects grace, not score. Zero-cost clusters have an infinite score and are never evicted.
6. Eviction starts only above `high_watermark`, proceeds from the lowest-ranked eligible cluster, and stops at `low_watermark` or when no eligible clusters remain. Grace and zero-cost clusters are skipped.
7. Keep storage facts separate from score presentation: never change a positive reclaimable cost into zero or invent a fixed byte threshold for “negligible” data. Any score normalization must leave reported cost and eviction estimates based on actual reclaimable bytes.
8. `df` measures filesystem-wide usage. Cluster cost is a logical estimate, not a promise of physical blocks freed; hardlinks are deduplicated, while reflinks, compression and snapshots can affect physical space.

## Source layout

- `src/config.rs`: TOML schema, validation, tracker and category matching.
- `src/model.rs`: domain and serialized API types; preserve compatibility with stored SQLite JSON.
- `src/qbittorrent.rs`: qBittorrent API and local fixture mode.
- `src/storage.rs`: file metadata, hardlink clustering and score.
- `src/engine.rs`: management cycle, ranking, grace and eviction.
- `src/autobrr.rs`, `src/autobrr/`: acquisition webhooks and release observations.
- `src/analytics.rs`: persisted transfer counters and time-period statistics.
- `src/db.rs`: SQLite schema, run records and history pagination.
- `src/dashboard.rs`: domain-to-dashboard serialization.
- `src/server.rs`: Axum endpoints, worker scheduling and frontend serving.
- `web/src/`: React dashboard, translations and shared UI.
- `deploy/`: Docker Compose example.

## Data and safety

- SQLite owns analytics, events, disk history, deletion batches, management runs, period baselines and the latest dashboard. Do not reintroduce JSON/JSONL persistence.
- Acquisition metadata comes only from live webhooks. Do not backfill it from release history or parse torrent names. Match by hash and addition time; missing freeleech data means normal.
- Preserve deserialization defaults and aliases for older SQLite records.
- `apply = false` and fixture mode must never issue deletion commands or provision remote webhooks. Dry previews do not persist transfer analytics. Incoming acquisition webhooks may write local data. Fixture files must stay within their local disk root.
- Scheduled and manual runs share one execution guard. The default interval is 3600 seconds.
- `POST /api/run` can delete torrents and has no authentication. Keep this API on a trusted network or behind access control at the reverse proxy.
- Never run destructive tests against production qBittorrent. SQLite migrations must be additive and non-destructive.

## Dashboard

- Views: Overview, Storage, Ranking, Leaderboard, History, Autobrr and Settings. Ranking is cluster-level; Leaderboard is per-torrent and capped at 100 rows.
- Grace status must come from the engine's actual grace decision. Cluster details can show members and cross-seeds, but must not imply separate reclaimable sizes for hardlinked copies.
- History defaults to errors and deletions; the All runs switch includes uneventful cycles.
- Localize user-facing strings in English and French through `web/src/lib/i18n.ts`. Use locale-aware dates and number formatting.
- Keep the interface compact. Avoid repeated subtitles, decorative cards and unrelated explanatory copy. Use shared shadcn/ui primitives and semantic theme tokens; keep light/dark mode and the Ink Green/Plum palettes consistent.
- Keep tables readable on mobile: prioritize names and decision-critical values, align numeric columns, and put secondary details in expandable content. Icon-only controls need accessible names.
- Check changed views in French and English, light and dark, at phone and desktop widths.

## Development

- `nix develop` provides Rust, pnpm, Node.js, SQLite and Watchexec.
- `make backend-dev` and `make frontend-dev` start the local development servers.
- `config.dev.toml` uses `apply = false` and local data. In this mode, Refresh reloads stored data; use `make fixture-run` for the read-only fixture flow.
- `make check` runs formatting, Rust checks/tests/Clippy and TypeScript checks. `make build` builds the frontend and release binary.
- Keep `Cargo.lock` and `web/pnpm-lock.yaml` in Git.
