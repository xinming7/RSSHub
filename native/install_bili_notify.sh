#!/usr/bin/env bash
# Install or reload the Bilibili -> Telegram launchd service.
set -euo pipefail
cd "$(dirname "$0")"
LABEL="gui/$(id -u)/com.bili.notify"
PLIST="$HOME/Library/LaunchAgents/com.bili.notify.plist"

if [ ! -f bili_config.json ]; then
  cp bili_config.example.json bili_config.json
  echo "Created bili_config.json from bili_config.example.json; configure Telegram before starting."
fi
chmod 600 bili_config.json

mkdir -p "$HOME/Library/LaunchAgents"
sed "s#__RSSHUB_NATIVE_DIR__#$(pwd)#g" com.bili.notify.plist > "$PLIST"
chmod 644 "$PLIST"

launchctl bootout "$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl kickstart -k "$LABEL"

sleep 2
launchctl print "$LABEL" 2>/dev/null | grep -E 'state =|pid =' | head -4 || true
echo "Bilibili notification service installed. Log: $(pwd)/bili_notify.log"
