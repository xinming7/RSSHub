#!/usr/bin/env bash
set -euo pipefail
LABEL="gui/$(id -u)/com.douyin.notify"
launchctl bootout "$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/com.douyin.notify.plist"
echo "Douyin notification service removed."
