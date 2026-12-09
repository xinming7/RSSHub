# Docker deployment

Local single-host deployment: one RSSHub container with bundled Chromium plus
Redis for the route cache. `native/` holds an alternative Node + launchd setup
on macOS; the two are mutually exclusive because both bind `127.0.0.1:1200`.

```bash
docker compose up -d      # start
docker compose ps         # status
docker compose logs -f    # follow logs
docker compose down       # stop (keeps the redis volume)
```

Health: <http://127.0.0.1:1200/healthz>. Batch-check the tracked routes with
`./check.sh urls.txt`.

## What differs from the upstream image and compose file

The image is the unmodified upstream build. The container filesystem is
untouched too: `docker diff rsshub` shows only runtime artifacts (Chromium
profile, font cache, app logs), `/app/dist` still carries the stock 30s browser
close timeout, and nothing is bind-mounted over `/app`. Every difference lives
in `docker-compose.yml` as a launch parameter.

### Topology versus the upstream `docker-compose.yml`

Upstream runs three services — lightweight `diygod/rsshub`, a separate
`ghcr.io/browserless/chromium`, and Redis — wired through
`PLAYWRIGHT_CDP_ENDPOINT`. This deployment collapses that into two: the
`chromium-bundled` image launches its own browser, so there is no browserless
service and no CDP endpoint.

| | upstream | here |
|---|---|---|
| RSSHub image | `diygod/rsshub` (no browser) | `diygod/rsshub:chromium-bundled` |
| Browser | separate `browserless` over CDP | bundled Chromium, local launch |
| `PLAYWRIGHT_CDP_ENDPOINT` | required | deliberately unset |
| Published port | `1200:1200` (all interfaces) | `127.0.0.1:1200:1200` |
| `restart` | `always` | `unless-stopped` |
| Redis | default persistence | `--save '' --appendonly no` (cache only) |

### Settings versus the image defaults

| Setting | Image default | Here | Why |
|---|---|---|---|
| `CMD` | `npm run start` | `node dist/index.mjs` | Skips the npm wrapper, ~164MB less RSS |
| `NODE_OPTIONS` | unset (Node auto-sizes, 2144MB in this VM) | `--max-old-space-size=512 --max-http-header-size=32768` | Caps the heap; sees below |
| `REQUEST_TIMEOUT` | 30000 | 120000 | First Zhihu/Xiaohongshu renders take 60-90s |
| `CACHE_TYPE` | memory | redis | Cache survives container restarts |
| `shm_size` | 64MB | 1GB | Chromium expects 1GB of shared memory |
| `logging` | unlimited | `local`, `10m` × 3 | 30MB cap per container |
| `ports` | container 1200 | bound to loopback only | Not exposed on the LAN |
| `NODE_ENV`, `TZ` | production, Asia/Shanghai | same | No change |
| `LD_PRELOAD`, `ENTRYPOINT`, `WORKDIR` | libjemalloc, `dumb-init --`, `/app` | not overridden | No change |

`REQUEST_RETRY: 2` and `CACHE_EXPIRE: 300` are written out but equal the
RSSHub defaults, so they change nothing.

### Why the heap cap is 512 and not 256

`--max-old-space-size` limits the old generation only; the real
`heap_size_limit` is roughly 96-110MB higher. Measured in this image:

| `--max-old-space-size` | `heap_size_limit` |
|---|---|
| unset | 2144MB |
| 256 | 352MB |
| 512 | 608MB |
| 1024 | 1120MB |

At 256 the container died on the YouTube route:

```
Incremental Mark-Compact 254.1 (257.3) -> 252.1 (255.6) MB
FATAL ERROR: Ineffective mark-compacts near heap limit
Allocation failed - JavaScript heap out of memory
```

`restart: unless-stopped` silently brought it back, so the only visible symptom
was failed requests. 512 matches the native launcher and has held steady since.
Peak observed memory is roughly 780MB with Chromium resident.

### Deliberately not changed

- **No UA override.** Pinning a Windows UA sets `config.isDefaultUA = false`,
  which disables RSSHub's per-request UA generation. Every Instagram request
  then returned 404 while Douyin failed identically with and without it. Leave
  `UA` unset.
- **No browser close-timeout patch.** Upstream hardcodes a 30s auto-close.
  Zhihu, Douyin and Bilibili pass explicit `closeTimeout` values (0 or 90s) and
  are unaffected; only Xiaohongshu's `util.ts` uses the 30s default, and it
  fails for unrelated anti-bot reasons before the timer matters.
- **No bind mounts.** Mounting anything at `/app/.env` would shadow the image's
  own `CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium` and break every
  browser-backed route on arm64.

## Cookies

Platform sessions live in `.env.cookies` at the repository root: mode 600,
git-ignored, parsed ahead of `.env` so its keys win on conflict.

```bash
cd native/tools && ./make_env.sh    # read cookies from local Chrome, mirror to .env.cookies
cd ../.. && docker compose up -d --force-recreate rsshub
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

Measured against this route set, with cookies loaded and Chromium absent:

| Route | Result |
|---|---|
| `/weibo/user/1195230310` | 10 items |
| `/youtube/channel/...` | 30 items |
| `/weibo/search/hot` | 52 items |
| `/github/activity/DIYgod` | 22 items |
| `/telegram/channel/awesomeRSSHub` | 20 items |
| `/bilibili/user/dynamic/2267573` | 12 items |
| `/bilibili/user/video/2267573` | 30 items |
| `/twitter/user/DIYgod` | 5 items |
| `/instagram/user/nasa` | 33 items |
| `/nhentai/search/language:chinese` | 25 items |
| `/xiaohongshu/user/.../notes` | 503 — no browser |
| `/douyin/user/MS4w...` | 503 — no browser |
| `/zhihu/people/activities/diygod` | 503 — 403 from the API |
| `/zhihu/hot` | 503 — 401 from the API |

So the lightweight image covers every route in `urls.txt` except Xiaohongshu
and Douyin, which genuinely need a browser. Zhihu fails on the API itself: a
direct `curl` with the same cookie returns 200, and the bundled image fails
identically, so the gap is in RSSHub's request signing, not in the missing
browser.

Resource cost, same route set:

| | bundled | lightweight |
|---|---|---|
| Image | 1.63GB | 649MB |
| Memory | ~777MB | ~328MB |

## Known gaps

- **Log rotation covers stdout only.** `max-size: 10m` applies to the Docker
  log driver. RSSHub also writes `/app/logs/combined.log` and `error.log` inside
  the container, which grow unbounded (28K after one day at default level).
- **No memory/CPU limits.** `Memory=0`, `NanoCpus=0`: the container may use the
  whole Docker VM. Fine for a single-user box, not for a shared host.
- **Xiaohongshu rate-limits quickly.** Fetching the full feed once puts it in a
  cooldown for tens of minutes; repeat requests return 503 even from a native
  install. That is the source site, not this configuration.

## Switching back to native

```bash
cd /path/to/RSSHub
docker compose down
launchctl enable gui/$(id -u)/com.rsshub.native
cd native && ./manage.sh start
```

Both bind `127.0.0.1:1200`, so stop one before starting the other.
