#!/usr/bin/env bash
# Stop and remove the Bilibili -> Telegram launchd service.
set -euo pipefail
LABEL="gui/$(id -u)/com.bili.notify"
PLIST="$HOME/Library/LaunchAgents/com.bili.notify.plist"
launchctl bootout "$LABEL" 2>/dev/null || true
rm -f "$PLIST"
echo "Bilibili notification service removed."
