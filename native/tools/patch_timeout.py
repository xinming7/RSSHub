#!/usr/bin/env python3
"""给 RSSHub 的浏览器关闭超时打补丁：30 秒 → 可配置（默认 180 秒）。

RSSHub 上游把 getPlaywrightPage 的浏览器自动关闭写死成 30 秒，
小红书/抖音这类加载慢的站点会被提前 kill。npm upgrade 后需重新执行本脚本。

用法： python3 patch_timeout.py
"""
import glob, sys

OLD = 'const scheduleClose = (browser, timeout = 3e4) => setTimeout(() => {'
NEW = 'const scheduleClose = (browser, timeout = (Number(process.env.RSSHUB_BROWSER_CLOSE_TIMEOUT) || 180000)) => setTimeout(() => {'

targets = glob.glob('../node_modules/rsshub/dist-lib/playwright-*.mjs')
if not targets:
    sys.exit("找不到 playwright-*.mjs，确认 rsshub 是否已安装")

patched = 0
for p in targets:
    s = open(p).read()
    if NEW in s:
        print(f"已打过补丁: {p}")
        continue
    if OLD not in s:
        print(f"⚠️  模式不匹配（上游可能已改）: {p}")
        continue
    open(p, 'w').write(s.replace(OLD, NEW))
    print(f"✅ 已打补丁: {p}")
    patched += 1

print(f"\n完成，本次修改 {patched} 个文件")
