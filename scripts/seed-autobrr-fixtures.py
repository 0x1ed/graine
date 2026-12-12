#!/usr/bin/env python3
import json
import sqlite3
from pathlib import Path

DB = Path(__file__).resolve().parent.parent / 'data' / 'fixture.sqlite3'

if not DB.is_file() or DB.is_symlink():
    raise SystemExit('Run make fixture-run first')
with sqlite3.connect(DB) as conn:
    state = json.loads(conn.execute("SELECT json FROM app_state WHERE key='analytics_state'").fetchone()[0])
    conn.execute('DELETE FROM acquisitions')
    count = 0
    for i, (torrent_hash, torrent) in enumerate(state['torrents'].items()):
        if torrent['category'].endswith('.cross'):
            continue
        added = torrent['added_on']
        discount = (0, 0, 50, 100)[i % 4]
        release = {
            'indexer': torrent['tracker'], 'size': torrent['all_time_downloaded_bytes'],
            'resolution': ('720p', '1080p', '2160p')[i % 3],
            'source': ('WEB-DL', 'BluRay', 'WEBRip')[i % 3],
            'codec': ('H.264', 'H.265', 'AV1')[i % 3], 'hdr': ('', 'HDR10', 'DV')[i % 3],
            'media_type': ('movie', 'episode', 'season')[i % 3], 'category': ('Movies', 'TV')[i % 2],
            'language': ('MULTi', 'FRENCH', 'VOSTFR')[i % 3], 'year': 2010 + i % 17,
            'seeders': i % 80, 'leechers': i % 25, 'freeleech': discount == 100,
            'freeleech_percent': discount,
        }
        record = {
            'hash': torrent_hash, 'received_at': added, 'origin': 'autobrr', 'discount': discount,
            'release': release, 'added_on': added, 'tracker': torrent['tracker'],
            'net_at_7d': torrent['all_time_uploaded_bytes'] - torrent['all_time_downloaded_bytes'] * (100 - discount) // 100,
        }
        conn.execute('INSERT INTO acquisitions VALUES (?, ?, ?)', (torrent_hash, added, json.dumps(record)))
        count += 1
print(f'Fixture acquisitions: {count}')
