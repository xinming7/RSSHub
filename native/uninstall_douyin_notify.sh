#!/usr/bin/env bash
set -euo pipefail
LABEL="gui/$(id -u)/com.douyin.notify"
launchctl bootout "$LABEL" 2>/dev/null || true
rm -f "$HOME/Library/LaunchAgents/com.douyin.notify.plist"
echo "抖音推送服务已停止并移除。"
