#!/usr/bin/env bash
# Install or reload the Bilibili -> Telegram launchd service.
set -euo pipefail
cd "$(dirname "$0")"
LABEL="gui/$(id -u)/com.bili.notify"
PLIST="$HOME/Library/LaunchAgents/com.bili.notify.plist"

mkdir -p "$HOME/Library/LaunchAgents"
sed "s#__RSSHUB_NATIVE_DIR__#$(pwd)#g" com.bili.notify.plist > "$PLIST"
chmod 644 "$PLIST"

launchctl bootout "$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl kickstart -k "$LABEL"

sleep 2
launchctl print "$LABEL" | grep -E 'state =|pid =' | head -4
echo "Bilibili notification service installed. Log: $(pwd)/bili_notify.log"
