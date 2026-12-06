# Cookie 自动提取工具

从本机 Chrome 登录态直接读取各平台 Cookie，生成 `../../cookie.env`。

## 原理

Chrome 在 macOS 上把 cookie 存在
`~/Library/Application Support/Google/Chrome/Default/Cookies`，
用 `v10` 格式 AES-128-CBC 加密，密钥在 Keychain 的 `Chrome Safe Storage`。

脚本调用 `security` 取密钥，PBKDF2-SHA1（1003 轮，salt=`saltysalt`）派生 16 字节，
再用 `openssl` 解密。首次运行会弹系统授权框，需要你点"允许"。

## 用法

```bash
cd /Users/liujiaming/Ai/project/RSSHub/native/tools

./make_env.sh                       # 一键生成全部平台的 cookie.env
python3 extract_cookies.py weibo.cn # 单独看某平台
```

生成后重启服务：

```bash
cd .. && ./manage.sh restart
```

## cookie 什么时候会失效

- 你在 Chrome 里退出登录
- 平台主动让 session 过期（一般几个月）
- 改了密码

失效后重新跑 `./make_env.sh` 再重启即可。

## 安全

- `cookie.env` 权限是 `600`，只你自己可读
- 文件在项目目录里，**不要提交到 git**
- 脚本不联网，不打印明文到终端（除 `--raw` 显式要求）
