#!/usr/bin/env python3
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen

url = "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_all.txt"
with urlopen(url, timeout=30) as response:
    hosts = sorted({urlsplit(line).hostname for line in response.read().decode().splitlines() if line.strip()} - {None})
if not hosts or len(hosts) < 10:
    raise SystemExit("Incomplete public tracker list")
path = Path(__file__).resolve().parents[1] / "src/public-trackers.txt"
path.write_text("# ngosang/trackerslist, trackers_all.txt\n" + "\n".join(hosts) + "\n")
