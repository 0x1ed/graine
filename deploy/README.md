# Deploy graine with Docker Compose

This directory is an example deployment for Linux Docker or Podman hosts, including NAS devices that provide a Docker/Compose environment.

## Prepare the host

Copy `compose.yaml` and the [main example configuration](../config.example.toml) to a persistent folder. Name the configuration `config.toml` and edit the following:

- `web_dir`: `/opt/graine/web` for the container.
- `apply`: `false` for initial testing.

- `qbittorrent.address`: qBittorrent's WebUI address, reachable from the container.
- `disk_path`: actual filesystem containing downloads.
- Bind mount: the **paths returned by qBittorrent** must exist inside the container at the same absolute location, including hardlinked files.
- `trackers` and `managed_categories`: match your own setup.
- Password: either save the WebUI password alone in `qbittorrent-password` and set `qbittorrent.password_file`, or remove that setting and its Compose mount, then enter the password in Settings.

The example uses `network_mode: host` on Linux. This allows `127.0.0.1` in `config.toml` to refer to qBittorrent on the same host. For an isolated Docker network, remove host networking, make qBittorrent reachable by the container, change `listen` to `0.0.0.0:3000`, and publish the web port only to the desired host interface (for example `127.0.0.1:3000:3000` behind a host reverse proxy).

## First start

```sh
mkdir -p data
chmod 700 data
# Edit config.toml and, if using password_file, create qbittorrent-password.
docker compose pull
docker compose up -d
docker compose logs -f graine
```

With `apply = false`, Graine serves stored data without contacting remote services automatically. Test the connections in Settings. To preview retention with the actual disk mounted, run:

```sh
docker compose run --rm graine --config /etc/graine/config.toml --once
```

Set `apply = true` after testing to enable automatic runs, actual deletions and automatic integration provisioning. Restart to reload the configuration file.

**Never run an old management service or timer and the new container simultaneously.** No JSONL migration is needed; SQLite is the source of truth.

## Upgrade and backups

```sh
docker compose pull
docker compose up -d
```

Persist `./data` across container upgrades. If the password was set through Settings, it is stored in SQLite and included in database backups. Keep backups private. Back up SQLite using `.backup`, not a plain copy of the active database file if WAL transactions may be pending:

```sh
sqlite3 data/graine.sqlite3 ".backup '/path/to/graine-backup.sqlite3'"
```

Use a destination directory writable by the user running the command. The exported database can also be used as `data/dev.sqlite3` on a development computer.

## Safety and portability

- Dashboard authentication is enabled by default. On first startup, the generated `admin` password appears once in the container logs; change it after signing in. OIDC can be configured as an alternative to local login; select Local, OIDC or None in Settings → Authentication. Set `[auth] enabled = false` only on a trusted network. Health checks and inbound acquisition webhooks remain public. Keep the service behind HTTPS and restrict webhook access to trusted senders.
- `/data/shared` is mounted **read-only** in the example because Graine reads metadata. qBittorrent still performs deletions through its API; the mount does **not** prevent them.
- Use a local Linux filesystem for correct inode and hardlink metadata. Graine supports ext4 and Btrfs for its logical accounting; Btrfs reflinks, compression and snapshots may affect actual physical space freed.
- The example image tag is `latest` and the default GitHub Actions build targets `linux/amd64`. For ARM NAS systems, build an `arm64` image or extend the workflow to publish a multi-architecture image.

## Acquisition metadata

Graine receives acquisition metadata through Autobrr webhook actions and Sonarr/Radarr On Grab webhooks. See the [main README](../README.md) for setup. No history polling. API keys are needed only for automatic provisioning.
