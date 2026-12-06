# Cookie 配置状态（2026-12-01）

## 数据来源

从本机 Chrome 登录态自动解密提取，工具在 `native/tools/`。

Chrome 158 在 macOS 上用 `v10` AES-128-CBC 加密 cookie，
密钥在 Keychain 的 `Chrome Safe Storage`。脚本用 PBKDF2-SHA1(1003轮, salt=`saltysalt`)
派生密钥后解密，无需手动复制。

```bash
cd native/tools && ./make_env.sh    # 重新提取全部平台
cd .. && ./manage.sh restart         # 重启生效
```

## 各平台结果

| 平台 | cookie 条数 | 路由实测 | 状态 |
|---|---|---|---|
| 小红书 | 17 | `/xiaohongshu/user/:id/notes` | ✅ 成功过 32 条，偶发 503（源站间歇限流） |
| B站 | 40 | `/bilibili/user/dynamic/:uid` | ✅ 12 条，稳定 |
| 知乎 | 16 | `/zhihu/people/activities/:id` | ✅ 7 条，稳定 |
| X / Twitter | 36 | `/twitter/user/:id` | ✅ 5 条 |
| Instagram | 8 | `/instagram/user/:id` | ✅ 33 条 |
| 抖音 | 76 | `/douyin/user/:uid` | ❌ 该路由走浏览器渲染，不读 cookie |
| 微博 | 9 | `/weibo/user/:uid` | ❌ 服务端返回 `ok:-100`，Chrome 里登录已失效 |

## 两个失败项的处理办法

### 微博：需要在 Chrome 里重新登录

RSSHub 的判定是微博接口返回 `data.ok === -100`，
说明 `.weibo.com` 的 `SUB` 已过期（这是服务端判定的，不是读取出错）。
重新登录 `weibo.com` 后跑 `./make_env.sh` 即可。

### 抖音：不是 cookie 的问题

RSSHub 的抖音路由 `lib/routes/douyin/user.ts` 用 Playwright 打开页面、
拦截 `/web/aweme/post` 接口响应。它完全不读 `DOUYIN_COOKIE`，
所以配 cookie 也没用。当前报 `invalid JSON (HTTP 200)`，说明接口返回了
风控页面而非 JSON。

可选方案：
1. 等 RSSHub 上游修（该路由一直不稳定）
2. 用 `NanmiCoder/MediaCrawler` 单独抓抖音
3. 用 `changedetection.io` 监控主页

## 安全提醒

`native/cookie.env` 含全部平台登录凭证：

- 权限 `600`，只有你可读
- 已写入 `.gitignore`，不会提交
- 不要在截图/日志里贴出内容
- Chrome 里退出登录后需重新生成
