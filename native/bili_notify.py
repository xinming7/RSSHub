#!/usr/bin/env python3
"""
B站 UP主动态 + 视频投稿 -> Telegram 推送
轮询本地 RSSHub，发现新内容时推送到 Telegram 频道。
用纯标准库实现，无第三方依赖。

配置在 bili_config.json，添加 UP主只需编辑该文件。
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
    return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))


def build_feeds(cfg):
    """从配置构建 feeds: key -> {url, source, label}"""
    feeds = {}
    base = cfg["rsshub_base"].rstrip("/")
    route_names = cfg.get("route_names", {"dynamic": "动态", "video": "视频"})
    for up in cfg["up_main"]:
        uid = up["uid"]
        name = up.get("name", uid)
        for route in up.get("routes", ["dynamic", "video"]):
            route_label = route_names.get(route, route)
            key = f"{uid}_{route}"  # 用 uid+路由做状态 key，改名不影响去重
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
    """把旧版按'动态'/'视频'存的状态迁移到新的 uid_route key。"""
    old_keys = {"动态": "dynamic", "视频": "video"}
    # 找出配置里的第一个 UP主（旧状态只有他）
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
    """把 UP主名字转成 Telegram hashtag 可用的片段。
    去掉 Telegram 不支持/易歧义的字符，保留中文、字母、数字、下划线。"""
    t = re.sub(r"[\s\-·/\\|()（）\[\]【】.,，。:：;；!！?？'\"“”‘’]+", "_", name.strip())
    t = re.sub(r"_+", "_", t).strip("_")
    # Telegram hashtag 不能全数字，且不能含 #；空则回退
    return t or "up"


def build_tags(cfg, item):
    """返回消息里的 hashtag 列表：平台 + 类型 + UP主 + 可配置分组。"""
    platform = cfg.get("tags", {}).get("platform", "B站")
    type_tag = {"dynamic": "动态", "video": "视频"}.get(item.get("_route"), item.get("_route") or "")

    # UP主标签：优先用配置里的 name；可在配置 tag_alias 里覆盖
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
    # 可选：按 UP主归组，例如 tags.groups: {"tech": ["25876945", ...]}
    for group, uids in (cfg.get("tags", {}).get("groups") or {}).items():
        if uid in uids:
            tags.append(sanitize_tag(group))
    # 去重保序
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
    """拉取一个 feed，返回本轮新增条目（已过滤已见）。初始化时只记录不返回。"""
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
    """跨源去重键：同一 UP + 同一 BV + 同一标题 视为同一条视频。
    转发/二次创作标题不同 -> key 不同 -> 不会被误合并。"""
    if not item.get("bv"):
        return None
    return f"{item['_uid']}|{item['bv']}|{norm_title(item['title'])}"


def check_once(state, cfg, feeds):
    pushed_media = set(state.get("pushed_media", []))

    # 1) 先全部收集
    candidates = []
    for key, info in feeds.items():
        candidates.extend(collect_feed(state, key, info, cfg))

    if not candidates:
        return

    # 2) 按媒体键分组；同键优先用 video 源（链接更直接）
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
    skipped = 0
    for g in order:
        members = groups[g]
        if g[0] != "uniq":
            # 如果历史上已推送过同一条视频，整组跳过
            if g in pushed_media:
                skipped += len(members)
                continue
            # 组内优先 video
            members.sort(key=lambda x: 0 if x["_route"] == "video" else 1)
            to_push.append(members[0])
            skipped += max(0, len(members) - 1)
        else:
            to_push.append(members[0])

    # 3) 推送（同一轮内按收集顺序，尽量旧->新）
    sent = 0
    delivered = set()
    for it in to_push:
        try:
            send_telegram(format_message(it, it["_label"], cfg), cfg)
            sent += 1
            delivered.add(it["fp"])
            mk = media_key(it)
            if mk:
                pushed_media.add(mk)
            log(f"📤 [{it['_source']}] 已推送: {it['title'][:50]}")
        except Exception as e:
            log(f"❌ [{it['_source']}] 推送失败，下轮重试: {e}")

    # 4) Mark only successfully delivered items as seen; keep failures retryable.
    # Duplicate candidates from the same media group are also considered handled.
    delivered.update(
        it["fp"]
        for it in candidates
        if media_key(it) in pushed_media
    )
    for it in candidates:
        if it["fp"] not in delivered:
            continue
        fs = state["feeds"][it["_feed_key"]]
        if it["fp"] not in fs["seen"]:
            fs["seen"].append(it["fp"])

    # 5) 持久化媒体去重键（限长）
    state["pushed_media"] = list(pushed_media)[-1000:]
    save_state(state)

    if sent or skipped:
        log(f"✅ 本轮推送 {sent} 条，跨源去重跳过 {skipped} 条")


def main():
    global cfg
    cfg = load_config()
    feeds = build_feeds(cfg)
    interval = int(os.environ.get("BILI_POLL_INTERVAL", cfg.get("interval", 60)))

    log(f"🚀 B站推送启动：{len(cfg['up_main'])} 个UP主，{len(feeds)} 个路由，间隔={interval}s")
    for key, info in feeds.items():
        log(f"   📡 {info['source']}: {info['url']}")

    state = load_state()
    state = migrate_state(state, feeds)
    save_state(state)  # 保存迁移结果，避免每次启动重复迁移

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
