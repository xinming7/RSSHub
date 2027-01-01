# 常追平台 → RSSHub 路由对照（按 RSSHub 当前代码核对）

把 `:参数` 换成真实值，前面加 `http://127.0.0.1:1200`。

## 国内平台

| 平台             | 路由                               | 参数怎么拿                                                       | 需要登录态                                         |
| ---------------- | ---------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------- |
| B站 UP主动态     | `/bilibili/user/dynamic/:uid`      | 空间页 URL 里的数字，如 `space.bilibili.com/2267573`             | 可选 `BILIBILI_COOKIE_<uid>`                       |
| B站 UP主视频     | `/bilibili/user/video/:uid`        | 同上                                                             | 可选                                               |
| 微博 博主        | `/weibo/user/:uid`                 | 主页 `weibo.com/u/1195230310` 里的数字；或控制台 `$CONFIG.oid`   | 受限博主需 `WEIBO_COOKIES`                         |
| 小红书 用户笔记  | `/xiaohongshu/user/:user_id/notes` | 主页 URL `xiaohongshu.com/user/profile/593032945e87e77791e03696` | **必须** `XIAOHONGSHU_COOKIE`                      |
| 抖音 博主        | `/douyin/user/:uid`                | 主页 URL 里的 `MS4wLjABAAAA...` 整段                             | 使用 Windows Chrome UA（`native/start.sh` 已配置） |
| 知乎 用户动态    | `/zhihu/people/activities/:id`     | 主页 `zhihu.com/people/diygod` 里的 `diygod`                     | 建议 `ZHIHU_COOKIES`                               |
| 小红书 收藏/专辑 | `/xiaohongshu/board/:board_id`     | 收藏夹 URL                                                       | 需 cookie                                          |

## 国外平台

| 平台                    | 路由                                   | 参数                             | 需要凭证                                                                   |
| ----------------------- | -------------------------------------- | -------------------------------- | -------------------------------------------------------------------------- |
| X / Twitter 用户        | `/twitter/user/:id`                    | 用户名，不带 @                   | `TWITTER_AUTH_TOKEN`（几乎必须）                                           |
| X 关键词                | `/twitter/keyword/:keyword`            | 关键词，空格用 `%20`             | 同上                                                                       |
| YouTube 频道            | `/youtube/channel/:id`                 | `UC...` 开头的频道 ID            | 可选 `YOUTUBE_KEY`                                                         |
| YouTube 账号            | `/youtube/user/:username`              | 带 @，如 `@JFlaMusic`            | 可选                                                                       |
| Instagram 用户          | `/instagram/user/:id`                  | 用户名                           | 可选 `INSTAGRAM_COOKIE`；私密账号不行                                      |
| Telegram 频道           | `/telegram/channel/:username`          | 频道 username，不带 @            | 公开频道匿名可读；国内需代理                                               |
| Reddit                  | `/reddit/user/:username`               | 用户名                           | 无                                                                         |
| GitHub 用户动态         | `/github/activity/:username`           | 用户名                           | 无                                                                         |
| Farnam Street (fs.blog) | `/rss/https%3A%2F%2Ffs.blog%2Ffeed%2F` | 无参数（URL-encode 的官方 feed） | 无；官方镜像需 `ALLOW_USER_SUPPLY_UNSAFE_DOMAIN=true`（已在 compose 配置） |

## 通用参数（任何路由后面都能接）

```
?limit=20            只要最近 20 条
?filter=AI|模型       只保留标题/正文命中关键词的（支持正则，| 要写成 \|）
?filterout=抽奖       排除关键词
?mode=fulltext       抓全文而不是摘要
?sorted=false        不按时间重排（保留站点原序）
?opencc=t2s          繁转简
```

## 常见失败原因

- **0 条内容 / 403**：没登录态 → 填对应 COOKIE；或被目标站风控 → 加大 `CACHE_EXPIRE`、降低轮询频率
- **超时**：需要 JS 渲染的路由（抖音/小红书）→ 抖音推送使用 `native/douyin_notify.mjs`，不依赖 RSSHub 路由
- **Telegram 路由报错**：国内直连不通 → `.env` 配 `TELEGRAM_PROXY_HOST/PORT`
- **路由 404**：该站点路由已下线或改名 → 查 docs.rsshub.app 最新路由
