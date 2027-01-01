# Native RSSHub deployment guide

This guide documents the local macOS + launchd deployment. The upstream RSSHub landing page remains in the repository root `README.md`.

## Local instance: tracked social accounts -> notifications

**当前支持两种方式：Docker Compose（推荐）或 Node 原生 + launchd。不要同时运行，二者都会绑定 1200 端口并可能重复推送。**

- 地址：`http://127.0.0.1:1200`
- 内存：约 **100–190 MB**（Docker 方案是 493 MB）
- 开机自启：是（launchd）

## 目录结构

```
RSSHub/
├── native/                    ← 原生配置、状态与 launchd 脚本
│   ├── start.sh               launch script (environment variables live here)
│   ├── manage.sh              服务管理：start/stop/restart/status/logs
│   ├── rsshub.log             运行日志
│   ├── rsshub.err.log         错误日志（崩溃看这个）
│   └── node_modules/          rsshub 及依赖（383 MB 磁盘）
├── docker-compose.yml         ← 推荐：RSSHub + 两个 Telegram 通知容器
├── docker-compose.split.yml   可选：为 RSSHub 增加共享 browserless
├── urls.txt                   追踪清单
├── check.sh                   批量体检
└── routes.md                  路由对照表
```

## 日常操作

Docker Compose 方式（抖音通知默认停用）：

```bash
cd /path/to/RSSHub
docker compose up -d --build
docker compose ps
docker compose logs -f telegram-notifier

# 需要时再启用抖音通知
docker compose --profile douyin up -d douyin-telegram-notifier
# 再次停用但不删除
docker compose stop douyin-telegram-notifier
```

原生方式：

```bash
cd /path/to/RSSHub/native

npm install            # first run: install rsshub and patchright
./manage.sh status     # 看状态 + 健康 + 内存
./manage.sh restart    # 重启
./manage.sh stop       # 停止
./manage.sh logs       # 跟踪日志
```

体检所有订阅：

```bash
cd /path/to/RSSHub && ./check.sh urls.txt
```

## 加一个要追的账号

1. 在 `routes.md` 查路由模板
2. 替换参数，例如 `/bilibili/user/dynamic/2267573`
3. 加进 `urls.txt`，跑 `./check.sh urls.txt` 确认有内容
4. 把 `http://127.0.0.1:1200/xxx` 丢进 RSS 阅读器或机器人

## 实测结果（2026-12-01，Node 原生版）

| 路由                              | 结果        | 耗时                 |
| --------------------------------- | ----------- | -------------------- |
| `/healthz`                        | ✅          | 即时                 |
| `/weibo/user/1195230310`          | ✅ 10 条    | ~14s                 |
| `/youtube/channel/...`            | ✅ 30 条    | ~10s                 |
| `/github/activity/DIYgod`         | ✅ 26 条    | ~14s                 |
| `/telegram/channel/awesomeRSSHub` | ✅ 20 条    | ~27s                 |
| `/zhihu/people/activities/diygod` | ✅ 7 条     | 首次 74s，缓存后即时 |
| `/bilibili/user/dynamic/2267573`  | ⚠️ 间歇 503 | 触发风控后需冷却     |

### 两个常见现象（不是配置错误）

**1. 首次请求很慢**：知乎首次要拉起 Chrome 渲染，约 60–90 秒。之后走缓存很快。
建议体检脚本用 `--max-time 180`，超时 60 秒会把正常请求误判为失败。

**2. B 站间歇 503 `this route is empty`**：源站风控，等几分钟自愈。
填 `BILIBILI_COOKIE_<uid>` 可显著改善。

## 与 Docker 方案的对比（实测）

|                | Docker（优化前） | Docker（方案 A） | **Node 原生**  |
| -------------- | ---------------- | ---------------- | -------------- |
| 常驻内存       | 493 MB           | 205 MB           | **100–190 MB** |
| 额外虚拟机开销 | 250 MB           | 250 MB           | **0**          |
| 磁盘           | 1.25 GB          | 1.25 GB          | 383 MB         |
| 开机自启       | ✅               | ✅               | ✅ launchd     |

## 从原生切回 Docker

先停止所有会重复工作的 launchd 服务，再启动 Compose：

```bash
open -a Docker && sleep 30
cd /path/to/RSSHub/native
./manage.sh stop
./uninstall_bili_notify.sh
./uninstall_douyin_notify.sh
cd .. && docker compose up -d --build
```

`docker-compose.yml` 会复用 `native/` 下的配置和状态文件，因此不会重新初始化已推送记录。
通知器每轮会在同一目录创建 `.bili_notify.lease` 或 `.douyin_notify.lease`。
第二个进程看到有效租约时会跳过本轮，不会重复发送。不要手动删除仍在更新的租约；
10 分钟没有心跳后才会被视为过期。

## 已知短板

- **知乎依赖本机 Google Chrome**（`CHROMIUM_EXECUTABLE_PATH` 指向 `/Applications/Google Chrome.app`）。
  好处是不用额外下载 150MB Chromium；代价是 Chrome 升级或路径变更时需同步改 `start.sh`。
- **单进程**：没有多核水平扩展，同时来 5 个以上重路由请求会排队。
- **缓存是内存型**（`CACHE_TYPE=memory`），重启后缓存清空、首次请求变慢。
  想持久化可装 Redis 并改 `start.sh` 里的 `CACHE_TYPE=redis`。
- **升级**：`cd native && npm i rsshub@latest && python3 tools/patch_timeout.py && ./manage.sh restart`

## 风控与安全

- 微博/B站有频控，`CACHE_EXPIRE` 目前 300 秒，别把轮询间隔设得比它短
- `1200` 默认只监听本机（`LISTEN_INADDR_ANY=0`）；要公网必须在 `.env` 显式设为 `1`，并加 `ACCESS_KEY` + HTTPS + 限流
- 小红书必须配 cookie（`XIAOHONGSHU_COOKIE`）；抖音路由可用，但必须使用 `native/start.sh` 中配置的 Windows Chrome UA

## B站动态 → Telegram 推送（2026-12-05 新增）

**需求**：UID `504934876`（渤海小吏）的**动态**和**视频投稿**更新时推送到 Telegram 频道 `XinMing | notification`（@xm7_notification_bot）。

**架构**：常驻 Python 脚本 → 每 300s 轮询本地 RSSHub 的两个路由 → 检测新内容 → 跨源去重 → Apprise 网关（`/notify/tg`）→ Telegram。

`bili_config.json` 的 `apprise.notify_url` 为空时回退为旧行为，直接调用 Telegram Bot API；Docker 版用环境变量 `BILI_APPRISE_URL` 覆盖（容器内必须用 `host.docker.internal`，`127.0.0.1` 指向容器自身）。

**监控路由**：

- `/bilibili/user/dynamic/504934876` — 动态
- `/bilibili/user/video/504934876` — 视频投稿

```bash
cd native
cp bili_config.example.json bili_config.json   # 首次运行后填写 Telegram 配置
python3 bili_notify.py --once                  # 手动跑一次（初始化/调试）
tail -f bili_notify.log         # 看推送日志

./install_bili_notify.sh        # 安装/重载 launchd 服务
./uninstall_bili_notify.sh      # 停止并移除服务
launchctl print gui/$(id -u)/com.bili.notify | grep -E 'state|pid'  # 服务状态
```

### ➕ 手动添加其他 B站 UP主

编辑 `native/bili_config.json`，在 `up_main` 数组里加一行即可：

```json
"up_main": [
  { "uid": "504934876", "name": "渤海小吏", "routes": ["dynamic", "video"] },
  { "uid": "另一个UP主的数字UID", "name": "UP主名字", "routes": ["dynamic", "video"] }
]
```

- `uid`：空间页 `space.bilibili.com/数字` 里的数字
- `name`：随便起，只用于推送消息里显示
- `routes`：`dynamic`=动态，`video`=视频投稿；只想要一种就只写一个

**当前已监控 19 个 UP主**（共 38 个 feed：动态+视频各 19），另有 1 个通用 RSS 源（Farnam Street），共 39 个 feed。

**改完必须重启服务生效**：

```bash
launchctl kickstart -k gui/$(id -u)/com.bili.notify
```

新加的 UP主首次会只记录现有内容（不刷屏），之后有新内容才推送。

**其他配置**也在 `bili_config.json`：`interval`（轮询秒数）、`apprise.notify_url`（网关地址，推荐）、`telegram`（token/chat_id，仅在网关留空时使用）、`rsshub_base`。

### ➕ 添加非 B 站 RSS 源（2027-01-01 新增）

`bili_config.json` 的 `rss_feeds` 数组可接入任意 RSSHub 路由，复用同一套轮询、去重、单轮上限和 Telegram 推送。当前已接入 Farnam Street：`/rss/https%3A%2F%2Ffs.blog%2Ffeed%2F`（官方镜像需 `ALLOW_USER_SUPPLY_UNSAFE_DOMAIN=true`，`docker-compose.yml` 已配置）。

```json
"rss_feeds": [
  {
    "id": "fs_blog",
    "name": "Farnam Street",
    "url": "/rss/https%3A%2F%2Ffs.blog%2Ffeed%2F",
    "route": "文章",
    "header": "Farnam Street 新文章",
    "tags": ["FarnamStreet", "文章"]
  }
]
```

- `id`：状态键（改名不影响去重）；`name`：日志来源名
- `url`：完整 URL 或 RSSHub 路由路径（相对路径自动拼 `rsshub_base`/`BILI_RSSHUB_BASE` 并带 `ACCESS_KEY`）
- 可选：`header`（推送标题，缺省为「platform+label+更新」）、`tags`（缺省用 platform+route+name）、`platform`（默认取 name）、`desc_limit`（摘要截断，默认 300）、`compact_desc`（压缩摘要空白，RSS 源默认 true）
- 推送消息格式与 B 站一致：标题 + 摘要 + 查看详情链接

改完重启：Docker 版执行 `docker compose build telegram-notifier && docker compose up -d telegram-notifier`。新 feed 首次只记录现有内容（不推送），之后有新条目才推送。

### 🔁 跨源去重（2026-12-06 修复）

**问题**：UP主投稿新视频时，同一条内容会同时出现在两个源里——

- 「动态」源：一条视频投稿转发，`link` 是动态 ID（`t.bilibili.com/...`）
- 「视频」源：原创投稿，`link` 是 BV 号（`bilibili.com/video/BV...`）

两源的 `guid` 完全不同，早期版本会把它**推送两次**（实测 12-06 11:00「盯着也能被偷光」被推了 2 次）。

**修复逻辑**：用媒体键 `UP主UID|BV号|标准化标题` 做跨源去重。

- 同一条视频在动态+视频两源 → 合并成 1 条，**优先用视频源**（链接更直接）
- 转发动态若标题不同（如「大家周末好～来看看新节目」）→ 标题不同则 key 不同，**独立保留**，不误合并
- 已推送的媒体键持久化在 `bili_notify_state.json` 的 `pushed_media` 字段（限 1000 条），防止动态先推、视频后到再补推一次
- BV 号从 `link`/`guid`/`description`/`enclosure` 里提取，正则 `BV[0-9A-Za-z]{10}`

**验证方式**：把同一视频的动态+视频两条同时作为"新内容"喂进去，应只推送 1 条且来源为 video。

**注意事项**：

- **首次运行只记录不推送**：新加的 feed 首次只记录现有内容，避免把历史条目一次性刷屏。之后只推新内容。
- **去重状态**：`bili_notify_state.json`（按 feed 分开保存，各最近 200 条指纹；另有 `pushed_media` 跨源去重键，最近 1000 条）。清空它 + 重启服务 = 重新初始化（所有 feed 都会重新记录不推送）。
- **单实例租约**：每轮开始时创建 `.bili_notify.lease`，抓取、发送和保存期间持续更新心跳，结束后释放。native 与 Docker 共用同一目录，因此不能同时投递；后启动的一方会跳过本轮。
- **防止旧内容补发**：`bili_config.json` 的 `max_age_days`（默认 7 天）会跳过超过阈值的旧内容；设为 `0` 表示不限制。没有 `pubDate` 的条目仍按新内容处理。
- **防止一次刷屏**：`max_push_per_round`（默认 5）限制单轮详细推送条数，多余条目合并成一条摘要，摘要发送成功后会标记为已处理，避免重复发送。
- **RSSHub 的坑**：`cookie.env` 里必须写 `BILIBILI_COOKIE_<uid>`（如 `BILIBILI_COOKIE_504934876`），全局 `BILIBILI_COOKIE` **不生效**。匿名请求会触发 `CaptchaError` 风控 503。
- Cookie 过期时：Chrome 重新登录 B站 → `cd native/tools && ./make_env.sh` → 脚本会读取 `bili_config.json` 的 `up_main`，自动生成全部 `BILIBILI_COOKIE_<uid>`，然后重启 RSSHub。

## 抖音作品 → Telegram 推送（2026-12-06 新增）

**需求**：抖音创作者发布新作品时，推送到与 B 站相同的 Telegram 频道。

**实现方式**：优先走本地 RSSHub 的 `/douyin/user/:uid` 路由，再检测新作品并推送。
RSSHub 失败时才自动启动浏览器兜底（patchright + 本机 Chrome），打开创作者主页并
捕获页面自身已签名的作品列表接口。

> **关键配置**：RSSHub 抖音路由对浏览器 UA 很敏感。`native/start.sh` 已固定为
> Windows Chrome UA；原先默认的 macOS UA 会返回空 JSON 或
> `Blocked by ArgusSecurityPlugin`。修改后实测 `/douyin/user/:uid` 返回 200 和 19 条作品。

**当前监控 8 个创作者**：

- 梦莱加德
- 如月初弦
- 社恐呆里克
- 老张是大佬
- 何老师在发呆
- 管家小葛
- 无穷小亮的科普日常
- 毒舌电影

```bash
cd native
node douyin_notify.mjs --once --dry-run   # 只抓取、不推送
node douyin_notify.mjs --once             # 手动跑一次
tail -f douyin_notify.log                 # 看日志

./install_douyin_notify.sh                # 安装/重载 launchd 服务
./uninstall_douyin_notify.sh              # 停止并移除服务
launchctl print gui/$(id -u)/com.douyin.notify | grep -E 'state|pid'
```

RSSHub 缓存命中时日志会显示数据源为 `RSSHub`；冷启动超时则自动切换浏览器兜底：

```text
💤 [梦莱加德] 无新作品（RSSHub，共 18 条）
```

### 添加抖音创作者

编辑 `native/douyin_config.json`，在 `creators` 数组加一行：

```json
{
    "sec_uid": "MS4wLjABAAAA...",
    "name": "创作者名字"
}
```

- `sec_uid`：打开创作者主页，URL 中 `https://www.douyin.com/user/` 后面的整段
- `name`：只用于 Telegram 消息和日志显示
- 原生方式改完执行 `./install_douyin_notify.sh` 重载服务；Docker 方式需先启用 `douyin` profile，再执行 `docker compose --profile douyin restart douyin-telegram-notifier`

首次运行时，脚本会记录当前首屏作品作为基线，不推送历史内容。
之后只推送基线外的新作品。`max_post_age_seconds`（默认 30 天）用于过滤
置顶作品在首页补位时带入的旧内容。

### Telegram 配置与消息形式

`douyin_config.json` 的 `telegram` 留空时，自动复用 `bili_config.json` 的
`telegram.token/chat_id`，因此两个平台会推送到同一频道。也可用环境变量覆盖：

```bash
DOUYIN_TELEGRAM_BOT_TOKEN=... DOUYIN_TELEGRAM_CHAT_ID=... node douyin_notify.mjs --once
```

抖音页面不返回 Telegram 可识别的 Open Graph 元数据，所以链接不会自动生成预览卡片。
推送改为 **发送封面图（`sendPhoto`）**：

- 封面从 RSSHub description 中提取
- RSSHub 没带封面时，用浏览器接口补齐
- 图片消息附带文案、日期、点赞数和“查看作品 →”按钮
- 封面下载或上传失败时自动降级为文字消息，不会漏推

### 数据源与兜底

- `use_rsshub: true`：优先请求 `rsshub_base/douyin/user/:sec_uid?limit=20`
- RSSHub 请求失败、返回 0 条或内容无效时，才启动浏览器兜底
- 浏览器兜底先走 PC 主页，再降级到移动分享页
- 可用环境变量覆盖 RSSHub 地址：
    - 原生：`DOUYIN_RSSHUB_BASE=http://127.0.0.1:1200`
    - Docker：Compose 已设为 `http://rsshub-feed-service:1200`
- 如需强制使用浏览器兜底，把 `use_rsshub` 设为 `false`

### 注意事项

- 抖音风控较强，轮询间隔默认 **300 秒**，不要降到几十秒
- RSSHub 失败后，浏览器兜底会自动刷新并降级到移动分享页；仍失败则等下一轮
- 如需强制浏览器兜底走移动分享页，可设 `DOUYIN_FORCE_MOBILE=1`
- 状态文件 `douyin_notify_state.json` 保存每人的 `seen/recent_ids/baseline_ids`；
- 每轮使用 `.douyin_notify.lease` 协调 native 与 Docker，第二个通知器会跳过本轮；
  清空后重启会重新初始化（不推送历史内容）
- PC 首屏偶尔会在置顶作品后补一条 2023 年的旧作品，`baseline_ids` 会把它排除，
  避免误推
- 原生方式需要保留 Google Chrome；路径在 `douyin_config.json` 的
  `browser.executable_path` 中配置。Docker 方式使用通知镜像内置的 Chromium。
