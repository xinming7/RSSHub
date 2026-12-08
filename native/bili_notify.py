#!/usr/bin/env python3
"""
Bilibili UP dynamics + video uploads -> Telegram notifications.
Poll local RSSHub and push new items to a Telegram channel.
Implemented with the Python standard library only.

Configure creators in bili_config.json.
"""
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

BASE_DIR = Path(__file__).parent
CONFIG_FILE = BASE_DIR / "bili_config.json"
STATE_FILE = BASE_DIR / "bili_notify_state.json"
LOG_FILE = Path(os.environ.get("BILI_NOTIFY_LOG", BASE_DIR / "bili_notify.log"))


def log(msg):
    line = f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def load_config():
    if not CONFIG_FILE.exists():
        example = BASE_DIR / "bili_config.example.json"
        if example.exists():
            CONFIG_FILE.write_text(example.read_text(encoding="utf-8"), encoding="utf-8")
            CONFIG_FILE.chmod(0o600)
            log(f"Created {CONFIG_FILE.name} from {example.name}; configure Telegram before starting")
        else:
            raise FileNotFoundError(f"Missing {CONFIG_FILE.name} and {example.name}")
    return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))


def build_feeds(cfg):
    """Build feeds from config: key -> {url, source, label}."""
    feeds = {}
    base = cfg["rsshub_base"].rstrip("/")
    route_names = cfg.get("route_names", {"dynamic": "动态", "video": "视频"})
    for up in cfg["up_main"]:
        uid = up["uid"]
        name = up.get("name", uid)
        for route in up.get("routes", ["dynamic", "video"]):
            route_label = route_names.get(route, route)
            key = f"{uid}_{route}"  # Use uid+route as state key so renames keep dedup stable.
            feeds[key] = {
                "url": f"{base}/bilibili/user/{route}/{uid}",
                "source": f"{name}·{route_label}",
                "label": f"{name} 的{route_label}",
                "uid": uid,
                "route": route,
            }
    return feeds


def fetch_rss(url):
    req = urllib.request.Request(url, headers={"User-Agent": "bili-notify/1.0"})
    with urllib.request.urlopen(req, timeout=90) as resp:
        return resp.read()


def strip_html(s):
    if not s:
        return ""
    s = re.sub(r"<[^>]+>", "", s)
    return html.unescape(s).strip()


BV_RE = re.compile(r"(BV[0-9A-Za-z]{10})")


def extract_bv(*texts):
    for t in texts:
        if not t:
            continue
        m = BV_RE.search(t)
        if m:
            return m.group(1)
    return None


def norm_title(t):
    return re.sub(r"\s+", "", t or "")


def parse_timestamp(value):
    if not value:
        return None
    try:
        parsed = parsedate_to_datetime(value)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp()
    except (TypeError, ValueError, OverflowError):
        return None


def parse_items(xml_bytes):
    root = ET.fromstring(xml_bytes)
    items = []
    for item in root.findall(".//item"):
        title = item.findtext("title", "")
        link = item.findtext("link", "")
        desc = item.findtext("description", "")
        enclosure = item.findtext("enclosure", "")
        guid = item.findtext("guid") or link or title
        fp = hashlib.sha256((guid + "|" + title).encode("utf-8")).hexdigest()[:16]
        items.append({
            "fp": fp,
            "title": strip_html(title),
            "link": link.strip(),
            "desc": strip_html(desc)[:300],
            "bv": extract_bv(link, guid, desc, enclosure),
            "pub_ts": parse_timestamp(item.findtext("pubDate")),
        })
    return items


def load_state():
    if STATE_FILE.exists():
        try:
            text = STATE_FILE.read_text(encoding="utf-8").strip()
            if text:
                return json.loads(text)
        except Exception as e:
            log(f"⚠️ 状态文件读取失败，将重建: {e}")
    return {"feeds": {}, "initialized": True}


def save_state(state):
    for key in state["feeds"]:
        v = state["feeds"][key]
        if isinstance(v, list):
            v = {"seen": v[-200:], "initialized": True}
        else:
            v["seen"] = v.get("seen", [])[-200:]
        state["feeds"][key] = v
    STATE_FILE.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def migrate_state(state, feeds):
    """Migrate legacy dynamic/video state keys to uid_route keys."""
    old_keys = {"动态": "dynamic", "视频": "video"}
    # Legacy state only covered the first configured creator.
    first_uid = cfg["up_main"][0]["uid"] if cfg["up_main"] else None
    if not first_uid:
        return state
    migrated = False
    for old_name, route in old_keys.items():
        new_key = f"{first_uid}_{route}"
        if old_name in state["feeds"] and new_key not in state["feeds"]:
            state["feeds"][new_key] = state["feeds"].pop(old_name)
            migrated = True
    if migrated:
        log(f"🔄 已迁移旧状态到新 key 格式")
    return state


def send_telegram(text, cfg):
    tg = cfg["telegram"]
    url = f"https://api.telegram.org/bot{tg['token']}/sendMessage"
    data = urllib.parse.urlencode({
        "chat_id": tg["chat_id"],
        "text": text,
        "parse_mode": "HTML",
        "disable_web_page_preview": "false",
    }).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/x-www-form-urlencoded"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        result = json.loads(resp.read())
    if not result.get("ok"):
        raise RuntimeError(f"Telegram API error: {result}")
    return result


def sanitize_tag(name):
    """Convert a creator name into a Telegram-safe hashtag fragment.
    Remove unsupported or ambiguous characters while keeping letters, digits, and underscores.
    """
    t = re.sub(r"[\s\-·/\\|()（）\[\]【】.,，。:：;；!！?？'\"“”‘’<>&]+", "_", name.strip())
    t = re.sub(r"_+", "_", t).strip("_")
    # Telegram hashtags cannot be all digits or contain #; fall back when empty.
    return t or "up"


def build_tags(cfg, item):
    """Return message hashtags: platform + type + creator + configured groups."""
    platform = cfg.get("tags", {}).get("platform", "B站")
    type_tag = {"dynamic": "动态", "video": "视频"}.get(item.get("_route"), item.get("_route") or "")

    # Use the configured creator name; tags.tag_alias can override it.
    uid = item.get("_uid", "")
    name = None
    for up in cfg.get("up_main", []):
        if up.get("uid") == uid:
            name = up.get("name") or uid
            break
    alias = cfg.get("tags", {}).get("tag_alias", {}).get(uid)
    if alias:
        name = alias
    up_tag = sanitize_tag(name or uid)

    tags = [sanitize_tag(platform), type_tag, up_tag]
    # Optional creator groups, e.g. tags.groups: {"tech": ["25876945", ...]}
    for group, uids in (cfg.get("tags", {}).get("groups") or {}).items():
        if uid in uids:
            tags.append(sanitize_tag(group))
    # Deduplicate while preserving order.
    seen, out = set(), []
    for t in tags:
        if t and t not in seen:
            seen.add(t)
            out.append(t)
    return " ".join("#" + t for t in out)


def format_message(item, label, cfg=None):
    title = html.escape(item["title"] or "（无标题）")
    desc = html.escape(item["desc"])
    msg = f"🆕 <b>B站{label}更新</b>"
    if cfg is not None:
        tags = build_tags(cfg, item)
        if tags:
            msg += f"\n{tags}"
    msg += f"\n\n<b>{title}</b>"
    if desc:
        msg += f"\n\n{desc}"
    if item["link"]:
        msg += f'\n\n<a href="{html.escape(item["link"])}">查看详情 →</a>'
    return msg


def collect_feed(state, key, info, cfg):
    """Fetch one feed and return unseen items. Initialization records items without returning them."""
    try:
        items = parse_items(fetch_rss(info["url"]))
    except Exception as e:
        log(f"⚠️ [{info['source']}] 拉取失败: {e}")
        return []

    if not items:
        log(f"⚠️ [{info['source']}] RSS 返回 0 条，跳过")
        return []

    feed_state = state["feeds"].setdefault(key, {"seen": [], "initialized": False})
    seen = set(feed_state["seen"])
    new_items = [it for it in items if it["fp"] not in seen]

    if not feed_state.get("initialized"):
        feed_state["seen"] = [it["fp"] for it in items]
        feed_state["initialized"] = True
        save_state(state)
        log(f"✅ [{info['source']}] 初始化完成，记录 {len(items)} 条现有内容（不推送）")
        return []

    for it in new_items:
        it["_feed_key"] = key
        it["_route"] = info["route"]
        it["_source"] = info["source"]
        it["_label"] = info["label"]
        it["_uid"] = info["uid"]

    if not new_items and os.environ.get("BILI_NOTIFY_VERBOSE", "1") != "0":
        log(f"💤 [{info['source']}] 无新内容（共 {len(items)} 条）")
    return new_items


def media_key(item):
    """Cross-source dedup key: same creator + BV + normalized title is one video.
    Reposts or re-uploads with different titles keep different keys.
    """
    if not item.get("bv"):
        return None
    return f"{item['_uid']}|{item['bv']}|{norm_title(item['title'])}"


def check_once(state, cfg, feeds):
    pushed_media = list(dict.fromkeys(state.get("pushed_media", [])))
    pushed_media_set = set(pushed_media)
    max_age_days = float(cfg.get("max_age_days", 7))
    max_age_seconds = max_age_days * 24 * 60 * 60 if max_age_days > 0 else None
    max_push = int(cfg.get("max_push_per_round", 5))
    if max_push < 1:
        max_push = 5

    # 1) Collect all candidates first.
    candidates = []
    for key, info in feeds.items():
        candidates.extend(collect_feed(state, key, info, cfg))

    if not candidates:
        return

    # 1b) Ignore old items that only reappeared because the upstream list changed.
    fresh = []
    stale = []
    unknown = []
    for it in candidates:
        if it.get("pub_ts") is None:
            unknown.append(it)
        elif max_age_seconds is None or time.time() - it["pub_ts"] <= max_age_seconds:
            fresh.append(it)
        else:
            stale.append(it)
    for it in stale:
        fs = state["feeds"][it["_feed_key"]]
        if it["fp"] not in fs["seen"]:
            fs["seen"].append(it["fp"])
        log(f"🕒 [{it['_source']}] 跳过旧内容（超过 {max_age_days:g} 天）: {it['title'][:50]}")
    if stale:
        save_state(state)
    candidates = fresh + unknown

    if not candidates:
        return

    # 2) Group by media key; prefer the video route for direct links.
    groups = {}
    order = []
    for it in candidates:
        mk = media_key(it)
        if mk is None:
            groups.setdefault(("uniq", it["fp"]), [it])
            order.append(("uniq", it["fp"]))
        else:
            if mk not in groups:
                groups[mk] = []
                order.append(mk)
            groups[mk].append(it)

    to_push = []
    deferred = []
    skipped = 0
    for g in order:
        members = groups[g]
        if g[0] != "uniq":
            # Skip the whole group if this media was already delivered.
            if g in pushed_media_set:
                skipped += len(members)
                continue
            # Prefer the video route within the group.
            members.sort(key=lambda x: 0 if x["_route"] == "video" else 1)
            chosen = members[0]
            skipped += max(0, len(members) - 1)
        else:
            chosen = members[0]

        if len(to_push) < max_push:
            to_push.append(chosen)
        else:
            deferred.append(chosen)

    # 3) Deliver in collection order, roughly oldest to newest.
    sent = 0
    delivered = set()
    for it in to_push:
        try:
            send_telegram(format_message(it, it["_label"], cfg), cfg)
            sent += 1
            delivered.add(it["fp"])
            mk = media_key(it)
            if mk and mk not in pushed_media_set:
                pushed_media.append(mk)
                pushed_media_set.add(mk)
            log(f"📤 [{it['_source']}] 已推送: {it['title'][:50]}")
        except Exception as e:
            log(f"❌ [{it['_source']}] 推送失败，下轮重试: {e}")

    # Mark duplicate candidates from delivered media groups as handled.
    delivered.update(
        it["fp"]
        for it in candidates
        if media_key(it) in pushed_media_set
    )
    for it in to_push:
        if it["fp"] not in delivered:
            continue
        fs = state["feeds"][it["_feed_key"]]
        if it["fp"] not in fs["seen"]:
            fs["seen"].append(it["fp"])

    # 5) Persist media dedup keys in delivery order and keep the newest 1000.
    state["pushed_media"] = pushed_media[-1000:]
    save_state(state)

    if deferred:
        summary_lines = [
            f"📋 另有 {len(deferred)} 条本轮未推送（单轮上限 {max_push}）",
            "",
        ]
        for it in deferred[:15]:
            summary_lines.append(f"• {it['_source']}: {it['title'][:80]}")
        if len(deferred) > 15:
            summary_lines.append(f"• ……以及另外 {len(deferred) - 15} 条")
        try:
            send_telegram("\n".join(summary_lines), cfg)
            log(f"📤 已发送积压摘要 {len(deferred)} 条")
            for it in deferred:
                fs = state["feeds"][it["_feed_key"]]
                if it["fp"] not in fs["seen"]:
                    fs["seen"].append(it["fp"])
                mk = media_key(it)
                if mk and mk not in pushed_media_set:
                    pushed_media.append(mk)
                    pushed_media_set.add(mk)
            state["pushed_media"] = pushed_media[-1000:]
            save_state(state)
        except Exception as e:
            log(f"❌ 积压摘要推送失败，下轮重试: {e}")

    if sent or skipped or deferred or stale:
        log(f"✅ 本轮推送 {sent} 条，跨源去重跳过 {skipped} 条，旧内容跳过 {len(stale)} 条，摘要 {len(deferred)} 条")


def main():
    global cfg
    cfg = load_config()
    feeds = build_feeds(cfg)
    interval = int(os.environ.get("BILI_POLL_INTERVAL", cfg.get("interval", 300)))

    log(f"🚀 B站推送启动：{len(cfg['up_main'])} 个UP主，{len(feeds)} 个路由，间隔={interval}s")
    for key, info in feeds.items():
        log(f"   📡 {info['source']}: {info['url']}")

    state = load_state()
    state = migrate_state(state, feeds)
    save_state(state)  # Persist migration so it does not run on every start.

    if "--once" in sys.argv:
        check_once(state, cfg, feeds)
        return

    while True:
        try:
            check_once(state, cfg, feeds)
        except Exception as e:
            log(f"❌ 未预期错误: {e}")
        time.sleep(interval)


if __name__ == "__main__":
    main()
