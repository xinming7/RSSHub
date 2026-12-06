#!/usr/bin/env python3
"""Patch RSSHub's browser close timeout from 30s to a configurable value (default 180s).

RSSHub hardcodes the browser auto-close in getPlaywrightPage to 30 seconds.
Slow sites such as Xiaohongshu and Douyin can be killed before loading.
Run this script again after every npm upgrade.

Usage: python3 patch_timeout.py
"""
import glob
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
OLD = 'const scheduleClose = (browser, timeout = 3e4) => setTimeout(() => {'
NEW = 'const scheduleClose = (browser, timeout = (Number(process.env.RSSHUB_BROWSER_CLOSE_TIMEOUT) || 180000)) => setTimeout(() => {'

targets = [
    p
    for p in glob.glob(str(BASE_DIR / 'node_modules/rsshub/dist-lib/playwright-*.mjs'))
    if 'scheduleClose' in Path(p).read_text()
]
if not targets:
    sys.exit("No RSSHub browser timeout implementation found; make sure rsshub is installed")

patched = 0
unmatched = []
for p in targets:
    s = open(p).read()
    if NEW in s:
        print(f"Already patched: {p}")
        continue
    if OLD not in s:
        print(f"Pattern not found (upstream may have changed): {p}")
        unmatched.append(p)
        continue
    open(p, 'w').write(s.replace(OLD, NEW))
    print(f"Patched: {p}")
    patched += 1

print(f"\nDone. Patched {patched} file(s).")
if unmatched:
    sys.exit(f"Unable to patch {len(unmatched)} RSSHub browser timeout file(s); update tools/patch_timeout.py")
