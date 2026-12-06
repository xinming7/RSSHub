#!/usr/bin/env bash
# 从 Chrome 读取各平台 Cookie，生成 RSSHub 用的 cookie.env
set -uo pipefail
cd "$(dirname "$0")"
OUT="../cookie.env"

{
  echo "# 由 tools/make_env.sh 自动生成，来源：本机 Chrome 登录态"
  echo "# 敏感文件，勿提交到 git"
  echo ""

  # 必须只用 weibo.cn 域的 cookie：weibo.com 的 SUB 是另一套，混用会互相覆盖导致 302
  v=$(python3 extract_cookies.py weibo.cn --raw 2>/dev/null)
  [ -n "$v" ] && printf "WEIBO_COOKIES='%s'\n\n" "$v"

  v=$(python3 extract_cookies.py xiaohongshu.com --raw 2>/dev/null)
  [ -n "$v" ] && printf "XIAOHONGSHU_COOKIE='%s'\n\n" "$v"

  v=$(python3 extract_cookies.py douyin.com --raw 2>/dev/null)
  [ -n "$v" ] && printf "DOUYIN_COOKIE='%s'\n\n" "$v"

  v=$(python3 extract_cookies.py bilibili.com --raw 2>/dev/null)
  [ -n "$v" ] && printf "BILIBILI_COOKIE='%s'\n\n" "$v"

  v=$(python3 extract_cookies.py zhihu.com --raw 2>/dev/null)
  [ -n "$v" ] && printf "ZHIHU_COOKIES='%s'\n\n" "$v"

  v=$(python3 extract_cookies.py instagram.com --raw 2>/dev/null)
  [ -n "$v" ] && printf "INSTAGRAM_COOKIE='%s'\n\n" "$v"
} > "$OUT"

chmod 600 "$OUT"
echo "生成 $OUT ($(wc -c < "$OUT" | tr -d ' ') 字节)"
grep -oE '^[A-Z_]+=' "$OUT" | tr -d '='
