#!/usr/bin/env bash
# Manage the native RSSHub launchd service.
set -euo pipefail
LABEL="gui/$(id -u)/com.rsshub.native"
PLIST="$HOME/Library/LaunchAgents/com.rsshub.native.plist"
TEMPLATE="$(cd "$(dirname "$0")" && pwd)/com.rsshub.native.plist"

ensure_plist() {
  if [ -f "$PLIST" ]; then
    return
  fi
  if [ ! -f "$TEMPLATE" ]; then
    echo "Start failed: LaunchAgent template not found: $TEMPLATE" >&2
    exit 1
  fi
  mkdir -p "$HOME/Library/LaunchAgents"
  sed "s#__RSSHUB_NATIVE_DIR__#$(cd "$(dirname "$0")" && pwd)#g" "$TEMPLATE" > "$PLIST"
  chmod 644 "$PLIST"
  echo "Installed LaunchAgent: $PLIST"
}

start_service() {
  ensure_plist
  if ! launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null; then
    launchctl kickstart "$LABEL"
  fi
  sleep 1
  if ! launchctl print "$LABEL" >/dev/null 2>&1; then
    echo "Start failed: launchd did not load $LABEL; check $PLIST and rsshub.err.log" >&2
    exit 1
  fi
  echo "Started"
}

case "${1:-status}" in
  start)    start_service ;;
  stop)     launchctl bootout "$LABEL" 2>/dev/null; echo "Stopped" ;;
  restart)
    if launchctl print "$LABEL" >/dev/null 2>&1; then
      launchctl kickstart -k "$LABEL"
    else
      start_service
    fi
    echo "Restarted"
    ;;
  logs)     tail -f "$(dirname "$0")/rsshub.log" ;;
  status)
    launchctl print "$LABEL" 2>/dev/null | grep -E "^\s+(state|pid|runs)" | head -3 || true
    echo -n "健康检查: "; curl -s -o /dev/null -w "%{http_code}\n" --max-time 10 --noproxy '*' http://127.0.0.1:1200/healthz || true
    PID=$(pgrep -f magpie-server | head -1 || true)
    if [ -n "$PID" ]; then
      ps -o rss= -p "$PID" | awk '{printf "内存: %.0f MB\n",$1/1024}'
    fi
    ;;
  *) echo "Usage: $0 {start|stop|restart|status|logs}" ;;
esac
