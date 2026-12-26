#!/bin/sh
set -eu

config_dir="${NOTIFIER_CONFIG_DIR:-/config}"
config_file="${config_dir}/bili_config.json"

if [ ! -f "$config_file" ]; then
    echo "Missing ${config_file}; copy native/bili_config.example.json into the notifier config volume." >&2
    exit 1
fi

exec python3 /app/bili_notify.py "$@"
