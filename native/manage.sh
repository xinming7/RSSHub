#!/usr/bin/env bash
# RSSHub 原生服务管理（launchd）
set -euo pipefail
LABEL="gui/$(id -u)/com.rsshub.native"
PLIST="$HOME/Library/LaunchAgents/com.rsshub.native.plist"

case "${1:-status}" in
  start)    launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl kickstart "$LABEL" 2>/dev/null || true; echo "已启动" ;;
  stop)     launchctl bootout "$LABEL" 2>/dev/null; echo "已停止" ;;
  restart)  launchctl kickstart -k "$LABEL"; echo "已重启" ;;
  logs)     tail -f "$(dirname "$0")/rsshub.log" ;;
  status)
    launchctl print "$LABEL" 2>/dev/null | grep -E "^\s+(state|pid|runs)" | head -3
    echo -n "健康检查: "; curl -s -o /dev/null -w "%{http_code}\n" --max-time 10 --noproxy '*' http://127.0.0.1:1200/healthz
    PID=$(pgrep -f magpie-server | head -1 || true)
    [ -n "$PID" ] && ps -o rss= -p "$PID" | awk '{printf "内存: %.0f MB\n",$1/1024}'
    ;;
  *) echo "用法: $0 {start|stop|restart|status|logs}" ;;
esac
