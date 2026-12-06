#!/usr/bin/env bash
# RSSHub 原生启动脚本（macOS / Node 26）
set -euo pipefail
# launchd 的 PATH 极简，必须显式补上 Homebrew
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
cd "$(dirname "$0")"

# 加载 cookie（由 tools/make_env.sh 生成，权限 600）
if [ -f cookie.env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./cookie.env
  set +a
fi

export NODE_ENV=production
export PORT="${PORT:-1200}"
export CACHE_TYPE=memory           # 想用 Redis 改成 redis
# export REDIS_URL='redis://127.0.0.1:6379/'
export CACHE_EXPIRE="${CACHE_EXPIRE:-300}"
export REQUEST_RETRY=2
export REQUEST_TIMEOUT=120000
# 浏览器自动关闭超时（配合 tools/patch_timeout.py，默认 180s）
export RSSHUB_BROWSER_CLOSE_TIMEOUT=180000
export TZ=Asia/Shanghai
# 抖音 PC 路由使用 Playwright 的 UA；macOS 默认 UA 实测会被风控返回空 JSON，
# 使用 Windows Chrome UA 可正常拿到 /douyin/user/:uid 内容。
export UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36'
# 限制 V8 堆，实测 256MB 够用
export NODE_OPTIONS='--max-old-space-size=512 --max-http-header-size=32768'
# 浏览器：复用本机 Google Chrome（不用额外下载 Chromium，省 ~150MB）
export CHROMIUM_EXECUTABLE_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

exec /opt/homebrew/bin/node node_modules/rsshub/dist-lib/magpie-server.mjs
