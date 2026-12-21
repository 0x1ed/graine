# graine

Graine frees disk space by removing completed qBittorrent torrents in selected categories. It keeps hardlinked cross-seeds together and protects new seeds during their grace period.

**Keep Graine on a trusted network or require authentication at the reverse proxy.** Graine has no login. With deletion enabled, anyone who can reach `POST /api/run` can trigger deletions through qBittorrent, even with a read-only data mount.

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

Open [Graine](http://127.0.0.1:3000) on the host. Test the qBittorrent connection in Settings and save your changes. With `apply = false`, startup, scheduled and manual runs still refresh the dashboard in dry mode. They do not delete torrents, persist transfer analytics or provision integrations.

When ready for automatic deletion, set `apply = true` in `config.toml` and run `docker compose restart graine`.

[Deployment](deploy/README.md) · [Configuration](docs/reference.md#configuration) · [Integrations](docs/reference.md#acquisition-webhooks) · [Development](docs/reference.md#local-development)
