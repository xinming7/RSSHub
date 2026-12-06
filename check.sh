#!/usr/bin/env bash
# 批量体检：验证一组 RSSHub 链接是否真能返回内容
# 用法： ./check.sh urls.txt          （每行一个完整链接，# 开头为注释）
#       ./check.sh urls.txt http://127.0.0.1:1200
set -uo pipefail
BASE="${2:-http://127.0.0.1:1200}"
FILE="${1:-urls.txt}"
[ -f "$FILE" ] || { echo "找不到 $FILE"; exit 1; }
ok=0; bad=0
while IFS= read -r line; do
  u="${line%%#*}"; u="$(echo "$u" | xargs)"
  [ -z "$u" ] && continue
  # 以 / 开头的相对路径自动拼上 BASE
  case "$u" in /*) u="$BASE$u";; esac
  body="$(curl -s --max-time 180 --noproxy '*' "$u")"
  code=$?
  # /healthz 之类返回纯文本的端点单独判定
  case "$u" in
    */healthz) if [ "$code" -eq 0 ] && [ -n "$body" ]; then
                 printf '✅ 健康  %s\n' "$u"; ok=$((ok+1)); else
                 printf '❌ 不健康  %s\n' "$u"; bad=$((bad+1)); fi
               continue;;
  esac
  items=$(printf '%s' "$body" | grep -o '<item' | wc -l | tr -d ' ')
  title=$(printf '%s' "$body" | sed -n 's:.*<title>\(.*\)</title>.*:\1:p' | head -1 | cut -c1-40)
  if [ "$code" -ne 0 ]; then
    printf '❌ 连接失败  %s\n' "$u"; bad=$((bad+1))
  elif [ "${items:-0}" -eq 0 ]; then
    printf '⚠️  0 条内容  %s\n' "$u"
    printf '%s' "$body" | grep -o '"message":"[^"]*"' | head -1 | sed 's/^/      /'
    bad=$((bad+1))
  else
    printf '✅ %3s 条  %-44s  %s\n' "$items" "$title" "$u"; ok=$((ok+1))
  fi
done < "$FILE"
echo "----"
echo "可用 $ok 个，异常 $bad 个"
