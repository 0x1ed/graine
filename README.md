# Graine

Graine is a qBittorrent retention manager. Its job is to keep the clusters that
earn the most upload for the storage they occupy, and only makes room when the
disk needs it.

Torrents that share hardlinked files (including cross-seeds) are treated as one
cluster. Clusters are ranked by inactivity-adjusted lifetime upload per
reclaimable byte. New torrents get a grace period. When the filesystem passes
the high watermark, Graine removes the lowest-ranked eligible clusters until it
reaches the low watermark.

The dashboard shows cluster ranking, reclaimable storage, tracker activity,
acquisition information and run history. Disk watermarks use
filesystem-wide usage, a cluster's reclaimable logical size is not a
promise of the exact physical space a deletion will free.

Dashboard authentication is enabled by default. On first startup, Graine generates an `admin` password and prints it once in the startup log; sign in and change it in Settings. OIDC can be configured as an alternative to local password authentication. Select Local, OIDC or None in Settings → Authentication, or set `auth.mode` in `config.toml`. Set `[auth] enabled = false` only for local or otherwise trusted-network deployments. Health checks and inbound acquisition webhooks remain public. Anyone who can reach Graine while authentication is disabled can use its settings and trigger deletions through qBittorrent, even with a read-only data mount.

## Docker Compose on Linux

From the repository root, copy the examples into a new directory.

```sh
mkdir graine-server && cd graine-server
cp ../deploy/compose.yaml .
cp ../config.example.toml config.toml
mkdir data
```

Before starting, edit `config.toml` and `compose.yaml`.

- Set **`apply = false`** (the example enables deletion) and `web_dir = "/opt/graine/web"`.
- Set the qBittorrent WebUI address, username, managed categories and disk watermarks.
- Match `disk_path` and the data mount to your downloads. Graine must see the same absolute paths as qBittorrent.
- Remove the `qbittorrent-password` mount to enter the password in Settings, or [use a password file](deploy/README.md).

```sh
docker compose up -d
```

Open [Graine](http://127.0.0.1:3000) on the host. Test the qBittorrent connection in Settings and save your changes. With `apply = false`, Refresh only reloads stored data. A new dashboard can be empty.

When ready for automatic deletion, set `apply = true` in `config.toml` and run `docker compose restart graine`.

[Deployment](deploy/README.md) · [Configuration](docs/reference.md#configuration) · [Integrations](docs/reference.md#acquisition-webhooks) · [Development](docs/reference.md#local-development)
