#!/usr/bin/env bash
# Install or reload the Douyin -> Telegram launchd service.
set -euo pipefail
cd "$(dirname "$0")"
LABEL="gui/$(id -u)/com.douyin.notify"
PLIST="$HOME/Library/LaunchAgents/com.douyin.notify.plist"

mkdir -p "$HOME/Library/LaunchAgents"
sed "s#/Users/liujiaming/Ai/project/RSSHub/native#$(pwd)#g" com.douyin.notify.plist > "$PLIST"
chmod 644 "$PLIST"

launchctl bootout "$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
launchctl kickstart -k "$LABEL"

sleep 2
# RSSHub can take 30-60 seconds on the first Douyin fetch; do not treat it as hung.
launchctl print "$LABEL" | grep -E 'state =|pid =' | head -4
echo "Douyin notification service installed. Log: $(pwd)/douyin_notify.log"
