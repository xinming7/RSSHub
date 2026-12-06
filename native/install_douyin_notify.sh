#!/usr/bin/env bash
# 安装/重载抖音 -> Telegram launchd 服务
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
# RSSHub 首次抓取抖音页面可能耗时 30–60 秒，launchd 不要把它当作卡死。
launchctl print "$LABEL" | grep -E 'state =|pid =' | head -4
echo "抖音推送服务已安装并启动。日志: $(pwd)/douyin_notify.log"
