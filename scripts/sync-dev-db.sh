#!/bin/sh
set -eu

host=$1
source=$2
target=data/dev.sqlite3
umask 077
mkdir -p data
if [ -e "$target-wal" ] || [ -e "$target-shm" ]; then
    echo 'Stop the local backend before syncing (SQLite sidecars exist).' >&2
    exit 1
fi
local_copy=$(mktemp data/.dev.sqlite3.XXXXXX)
remote_copy=
cleanup() {
    rm -f "$local_copy"
    if [ -n "$remote_copy" ]; then
        ssh "$host" "rm -f -- '$remote_copy'" || true
    fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
remote_copy=$(ssh "$host" 'umask 077; mktemp "$HOME/.graine-dev.XXXXXX"')
ssh -t "$host" "sudo nix run nixpkgs#sqlite -- -readonly '$source' \".timeout 10000\" \".backup '$remote_copy'\""
scp "$host:$remote_copy" "$local_copy"
[ "$(sqlite3 -readonly "$local_copy" 'PRAGMA quick_check;')" = ok ]
if [ -e "$target-wal" ] || [ -e "$target-shm" ]; then
    echo 'Local backend is running; refusing to replace the database.' >&2
    exit 1
fi
mv -f "$local_copy" "$target"
printf 'Synced %s\n' "$target"
