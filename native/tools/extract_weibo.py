#!/usr/bin/env python3
"""Weibo-specific merge of .weibo.com and .weibo.cn cookies for RSSHub's m.weibo.cn API."""
import sys
sys.path.insert(0, '.')
from extract_cookies import PROFILE, derive, decrypt, get_safe_storage_key
import os, shutil, sqlite3, tempfile

tmp = tempfile.mkdtemp()
dst = os.path.join(tmp, "Cookies")
shutil.copy2(PROFILE, dst)
for ext in ("-wal", "-shm"):
    src = PROFILE + ext
    if os.path.exists(src):
        shutil.copy2(src, dst + ext)

dk = derive(get_safe_storage_key())
con = sqlite3.connect(dst)
rows = con.execute(
    "SELECT host_key, name, encrypted_value, value FROM cookies "
    "WHERE host_key LIKE '%weibo.com%' OR host_key LIKE '%weibo.cn%' "
    "ORDER BY host_key='.weibo.com' DESC, length(host_key) DESC, name"
).fetchall()
con.close()
shutil.rmtree(tmp, ignore_errors=True)

seen, pairs = set(), []
for host, name, enc, plain in rows:
    val = plain if plain else decrypt(enc, dk)
    if not val or name in seen:
        continue
    seen.add(name)
    pairs.append(f"{name}={val}")

print("; ".join(pairs))
