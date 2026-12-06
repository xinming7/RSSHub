# native 运行说明

RSSHub 本地实例使用 Node 原生方式运行，见项目根目录 `README.md`。

## 抖音 → Telegram

- 主脚本：`douyin_notify.mjs`
- 配置：`douyin_config.json`（添加 `creators[].sec_uid`）
- 状态：`douyin_notify_state.json`
- 日志：`douyin_notify.log`
- launchd 模板：`com.douyin.notify.plist`
- 安装/重载：`./install_douyin_notify.sh`
- 停止/移除：`./uninstall_douyin_notify.sh`

手动验证：

```bash
node douyin_notify.mjs --once --dry-run
node douyin_notify.mjs --once
```

默认每 300 秒抓取一次：优先走 RSSHub `/douyin/user/:uid`，失败后才启动浏览器兜底。
当前配置 8 个创作者；RSSHub 冷启动较慢时会自动切换浏览器。
RSSHub 需由 `start.sh` 启动，且 `UA` 必须为 Windows Chrome UA（已配置）。
