#!/usr/bin/env bash
# Batch check whether a list of RSSHub URLs returns content.
# Usage: ./check.sh urls.txt          (one URL per line; # starts a comment)
#        ./check.sh urls.txt http://127.0.0.1:1200
set -uo pipefail
BASE="${2:-http://127.0.0.1:1200}"
FILE="${1:-urls.txt}"
[ -f "$FILE" ] || { echo "File not found: $FILE"; exit 1; }

# RSSHub protects routes when ACCESS_KEY is set. Read the same local secret that
# Compose passes to the container, while allowing an explicit shell override.
ACCESS_KEY="${RSSHUB_ACCESS_KEY:-${ACCESS_KEY:-}}"
if [ -z "$ACCESS_KEY" ] && [ -f .env ]; then
  ACCESS_KEY="$(awk -F= '/^[[:space:]]*ACCESS_KEY[[:space:]]*=/{sub(/^[^=]*=/, ""); print; exit}' .env)"
fi

ok=0; bad=0
while IFS= read -r line; do
  u="${line%%#*}"; u="$(echo "$u" | xargs)"
  [ -z "$u" ] && continue
  # Prefix relative paths that start with / by BASE.
  case "$u" in /*) u="$BASE$u";; esac

  # Keep the displayed URL clean; add the access key only to the request.
  request_url="$u"
  if [ -n "$ACCESS_KEY" ]; then
    case "$request_url" in
      *\?*) request_url="$request_url&key=$ACCESS_KEY" ;;
      *) request_url="$request_url?key=$ACCESS_KEY" ;;
    esac
  fi

  body="$(curl -s --max-time 180 --noproxy '*' "$request_url")"
  code=$?
  # Handle plain-text endpoints such as /healthz separately.
  case "$u" in
    */healthz) if [ "$code" -eq 0 ] && [ -n "$body" ]; then
                 printf '✅ 健康  %s\n' "$u"; ok=$((ok+1)); else
                 printf '❌ 不健康  %s\n' "$u"; bad=$((bad+1)); fi
               continue;;
  esac
  items=$(printf '%s' "$body" | grep -o '<item' | wc -l | tr -d ' ')
  title=$(printf '%s' "$body" | sed -n 's:.*<title>\(.*\)</title>.*:\1:p' | head -1 | cut -c1-40)
  if [ "$code" -ne 0 ]; then
    printf '❌ connection failed  %s\n' "$u"; bad=$((bad+1))
  elif [ "${items:-0}" -eq 0 ]; then
    printf '⚠️  0 items  %s\n' "$u"
    printf '%s' "$body" | grep -o '"message":"[^"]*"' | head -1 | sed 's/^/      /'
    bad=$((bad+1))
  else
    printf '✅ %3s 条  %-44s  %s\n' "$items" "$title" "$u"; ok=$((ok+1))
  fi
done < "$FILE"
echo "----"
echo "Healthy: $ok, failed: $bad"
