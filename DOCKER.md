# Docker deployment

Local Docker Compose stack with four services; three start by default:

| Service                    | Responsibility                                                       |
| -------------------------- | -------------------------------------------------------------------- |
| `rsshub-feed-service`      | Upstream RSSHub routes, exposed on port `1200`                       |
| `rsshub-cache`             | Redis cache for RSSHub                                               |
| `telegram-notifier`        | Polls Bilibili and generic RSS routes and sends Telegram updates     |
| `douyin-telegram-notifier` | Optional; polls Douyin routes with an in-container Chromium fallback |

The RSSHub image is the unmodified upstream lightweight image. It has no browser,
so browser-backed RSSHub routes still return `503`; the Douyin notifier carries
its own Chromium and does not depend on the RSSHub image for browser fallback.
`native/` remains the host-native alternative and shares configuration/state with
the notifier containers.

```bash
docker compose up -d --build   # start the default stack
docker compose ps              # status
docker compose logs -f         # follow all logs
docker compose down            # stop (keeps the cache volume)
```

Health: <http://127.0.0.1:1200/healthz>. Batch-check the tracked routes with
`./check.sh urls.txt`.

## Service names

Service and container names intentionally describe their role:

- `rsshub-feed-service` serves feeds.
- `rsshub-cache` stores transient cache data.
- `telegram-notifier` handles Bilibili and generic RSS notifications.
- `douyin-telegram-notifier` handles Douyin notifications and is disabled by
  default through the `douyin` Compose profile.
- `rsshub-browser` is the optional shared browser sidecar in
  `docker-compose.split.yml`.

## Enabling and disabling Douyin notifications

Douyin notifications are disabled by default because the browser fallback is
memory-heavy. The container, image, configuration, and state are retained.

Start only the Douyin notifier when needed:

```bash
docker compose --profile douyin up -d douyin-telegram-notifier
```

Stop it again without deleting anything:

```bash
docker compose stop douyin-telegram-notifier
```

A normal `docker compose up -d` does not start the Douyin service.

## Notifier configuration and state

The notifier containers bind-mount `./native` at `/config`. They read the same
files as the native services:

- `native/bili_config.json`
- `native/bili_notify_state.json`
- `native/douyin_config.json`
- `native/douyin_notify_state.json`

This keeps an existing deployment's deduplication state intact when switching
from launchd to Compose. Do not run the native launchd notifiers and their
container counterparts at the same time, or both may process the same update.
The notifiers also use a shared lease directory (`.bili_notify.lease` or
`.douyin_notify.lease`) during each poll. A second process skips the round
instead of sending the same item. Do not remove a live lease manually. It
expires after 10 minutes without a heartbeat.

The containers receive RSSHub's internal address through:

- `BILI_RSSHUB_BASE=http://rsshub-feed-service:1200`
- `DOUYIN_RSSHUB_BASE=http://rsshub-feed-service:1200`

`ACCESS_KEY` comes from `.env` and is passed to both notifiers.

## Telegram delivery through Apprise

The Bilibili notifier can hand messages to an Apprise API gateway instead of
calling the Telegram Bot API itself. The token then lives in one place, and
extra channels can be added without touching the notifier.

Compose sets `BILI_APPRISE_URL=http://host.docker.internal:8000/notify/tg`.
Inside a container, `127.0.0.1` points at the container itself, so the host
gateway must be reached through `host.docker.internal`.

Setting `BILI_APPRISE_URL` to an empty string, or leaving
`apprise.notify_url` blank in `native/bili_config.json`, falls back to the old
direct Telegram path using `telegram.token` / `telegram.chat_id`.

The gateway must already hold a saved configuration for the `tg` key:

```bash
curl -X POST http://127.0.0.1:8000/add/tg \
  --data-urlencode 'urls=tgram://<bot_token>/<chat_id>/?preview=yes'
```

`preview=yes` keeps link previews, matching the previous
`disable_web_page_preview=false` behaviour. Verify with `curl -s
http://127.0.0.1:8000/status`; `can_write_config` must be `true`.

## What differs from the upstream image

The image is the unmodified upstream build. The container filesystem is
untouched too: `docker diff rsshub-feed-service` shows only runtime artifacts
such as Chromium profile data and app logs. Nothing is bind-mounted over `/app`.
Every RSSHub difference lives in `docker-compose.yml` as a launch parameter.

### Settings versus the image defaults

| Setting           | Image default   | Here                                                    | Why                                    |
| ----------------- | --------------- | ------------------------------------------------------- | -------------------------------------- |
| `CMD`             | `npm run start` | `node dist/index.mjs`                                   | Skips the npm wrapper, ~164MB less RSS |
| `NODE_OPTIONS`    | unset           | `--max-old-space-size=512 --max-http-header-size=32768` | Caps the heap                          |
| `REQUEST_TIMEOUT` | 30000           | 120000                                                  | Slow first renders need more time      |
| `CACHE_TYPE`      | memory          | redis                                                   | Cache survives container restarts      |
| `shm_size`        | 64MB            | 1GB                                                     | Safe for browser switching             |
| `logging`         | unlimited       | `local`, `10m` × 3                                      | 30MB cap per container                 |
| `ports`           | container 1200  | `0.0.0.0:1200`                                          | LAN access, protected by `ACCESS_KEY`  |

### Image versions are pinned, not rolling

The RSSHub image is pinned to a revision tag:

```text
diygod/rsshub:a1c026c7ae0f2ca4b8fc1c164d4ba5d05ee24d0d
```

The notifier images are built locally and tagged:

```text
rsshub-local/telegram-notifier:2026.12.13
rsshub-local/douyin-telegram-notifier:2026.12.13
```

Pinning has a cost: route fixes stop arriving on their own. RSSHub routes break
whenever a target site changes, so upgrades need a deliberate process rather
than a blind `docker compose pull`.

#### Upgrading RSSHub

```bash
# 1. Find the current upstream release
curl -s 'https://hub.docker.com/v2/repositories/diygod/rsshub/tags?page_size=20' \
  | python3 -c 'import json,sys; [print(t["name"], t["last_updated"]) for t in json.load(sys.stdin)["results"]]'

# 2. Check the new build before touching the live container.
#    Do NOT use --env-file here: docker run keeps single quotes in .env.cookies
#    while Compose strips them.
COOK=$(python3 -c "
for line in open('.env.cookies'):
    if line.startswith('ZHIHU_COOKIES='):
        print(line.split('=', 1)[1].strip().strip(chr(39)))
")
docker run -d --name rh-verify -p 127.0.0.1:1211:1200 \
  -e "ZHIHU_COOKIES=$COOK" -e CACHE_TYPE=memory \
  -e REQUEST_TIMEOUT=120000 -e NODE_OPTIONS='--max-old-space-size=512' \
  diygod/rsshub:<new-revision>

# 3. Update the image line in docker-compose.yml, then recreate.
docker compose up -d --no-deps rsshub-feed-service
```

#### Upgrading notifier images

```bash
docker compose build telegram-notifier douyin-telegram-notifier
docker compose up -d --no-deps telegram-notifier douyin-telegram-notifier
```

If you update a notifier source file under `containers/`, rebuild the
corresponding image. The container does not execute files from the bind-mounted
`native/` directory except configuration and state.

## Switching from native to Docker

Keep only one notifier owner. Stop the native launchd jobs before recreating
the containers:

```bash
cd native
./uninstall_bili_notify.sh
./uninstall_douyin_notify.sh
cd ..
docker compose up -d --no-deps --force-recreate telegram-notifier
```

The Bilibili container is enabled by default. Start the Douyin container only
when it is needed:

```bash
docker compose --profile douyin up -d douyin-telegram-notifier
```

## Cookies

Platform sessions live in `.env.cookies` at the repository root: mode 600,
git-ignored, parsed ahead of `.env` so its keys win on conflict.

```bash
cd native/tools && ./make_env.sh    # read cookies from local Chrome, mirror to .env.cookies
cd ../.. && docker compose up -d --force-recreate rsshub-feed-service
```

The generator writes `native/cookie.env` and then installs an identical copy to
`.env.cookies`, so the native launcher and Docker stay in sync.

Cookies expire. When routes start returning `503` with `Cookies expired` or an
empty feed, re-run the generator and recreate the container.

## Running without Chromium

The lightweight `diygod/rsshub` image ships no browser at all:

```
$ node -e 'import("patchright").then(...)'
LAUNCH FAILED: browserType.launch: Executable doesn't exist at
/app/node_modules/.cache/ms-playwright/chromium_headless_shell-1248/...
```

Measured against `urls.txt` with cookies loaded and no browser present:

| Route                              | Result                |
| ---------------------------------- | --------------------- |
| `/weibo/user/1195230310`           | 10 items              |
| `/youtube/channel/...`             | 30 items              |
| `/weibo/search/hot`                | 52 items              |
| `/github/activity/DIYgod`          | 22 items              |
| `/telegram/channel/awesomeRSSHub`  | 20 items              |
| `/bilibili/user/dynamic/2267573`   | 12 items              |
| `/bilibili/user/video/2267573`     | 30 items              |
| `/twitter/user/DIYgod`             | 5 items               |
| `/instagram/user/nasa`             | 33 items              |
| `/nhentai/search/language:chinese` | 25 items              |
| `/xiaohongshu/user/.../notes`      | 503 — needs a browser |
| `/douyin/user/MS4w...`             | 503 — needs a browser |

Everything except Xiaohongshu and Douyin works. Those two fail immediately with
`Executable doesn't exist`, not after a timeout, since there is no CDP endpoint
to wait on.

Zhihu works under Compose. A 403 in a hand-rolled test container usually means
the cookie was passed with `docker run --env-file`, which preserves the single
quotes in `.env.cookies` and invalidates the signed request. See the note in
"Upgrading" and the Known gaps section. Compose strips those quotes, so it is
unaffected.

Cost, same route set:

|        | bundled | lightweight (current) |
| ------ | ------- | --------------------- |
| Image  | 1.63GB  | 649MB                 |
| Memory | ~777MB  | ~333MB                |

## Restoring a browser

Either put the browser back inside the image:

```yaml
# replace the pinned revision with a bundled tag
image: diygod/rsshub:chromium-bundled
```

Or keep this image and add a browserless sidecar —
`docker-compose.split.yml` already wires that up:

```bash
docker compose -f docker-compose.yml -f docker-compose.split.yml up -d
```

Both options make Xiaohongshu and Douyin work again. The first costs ~445MB more
memory; the second adds a service but lets the browser restart independently.

## Known gaps

- **Log rotation covers stdout only.** `max-size: 10m` applies to the Docker
  log driver. RSSHub also writes `/app/logs/combined.log` and `error.log` inside
  the container, which grow unbounded (28K after one day at default level).
- **No memory/CPU limits.** `Memory=0`, `NanoCpus=0`: the container may use the
  whole Docker VM. Fine for a single-user box, not for a shared host.
- **RSSHub browser routes are unavailable.** Xiaohongshu and the RSSHub
  Douyin route need a browser, which the lightweight feed image does not have.
  The separate Douyin notifier has its own Chromium fallback.
- **Xiaohongshu also rate-limits quickly.** Even with a browser, fetching the
  full feed once puts it in a cooldown for tens of minutes; repeat requests then
  return 503 from a native install too. That part is the source site.
- **Zhihu looks flaky in ad-hoc containers.** `docker run --env-file` keeps the
  single quotes around values in `.env.cookies`, while Compose strips them. A
  quoted `ZHIHU_COOKIES` makes the signed API request return 403, which looks
  exactly like a version regression. Compose is unaffected. When testing a new
  image with `docker run`, pass cookies with a bare `-e` as shown above.

## Switching back to native

```bash
cd /path/to/RSSHub
docker compose down
launchctl enable gui/$(id -u)/com.rsshub.native
launchctl bootout gui/$(id -u)/com.bili.notify 2>/dev/null || true
launchctl bootout gui/$(id -u)/com.douyin.notify 2>/dev/null || true
cd native && ./manage.sh start
./install_bili_notify.sh
```

Both bind `127.0.0.1:1200`, so stop one before starting the other.
