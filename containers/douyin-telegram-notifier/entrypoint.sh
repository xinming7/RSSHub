#!/bin/sh
set -eu

config_dir="${NOTIFIER_CONFIG_DIR:-/config}"
config_file="${config_dir}/douyin_config.json"

if [ ! -f "$config_file" ]; then
    echo "Missing ${config_file}; copy native/douyin_config.json into the notifier config volume." >&2
    exit 1
fi

exec node /app/douyin_notify.mjs "$@"
