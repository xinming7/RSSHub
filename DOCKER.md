# Docker deployment

Local single-host deployment: one lightweight RSSHub container (no browser)
plus Redis for the route cache. `native/` holds an alternative Node + launchd
setup on macOS; the two are mutually exclusive because both bind
`127.0.0.1:1200`.

The image ships no browser, so browser-backed routes (Xiaohongshu, Douyin)
return 503. See [Running without Chromium](#running-without-chromium) for the
measured breakdown, and [Restoring a browser](#restoring-a-browser) to switch
back.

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
`PLAYWRIGHT_CDP_ENDPOINT`. This deployment runs two: the same RSSHub image with
no browser service at all.

| | upstream | here |
|---|---|---|
| RSSHub image | `diygod/rsshub` | `diygod/rsshub` (same) |
| Browser | separate `browserless` over CDP | none |
| `PLAYWRIGHT_CDP_ENDPOINT` | required | deliberately unset |
| Published port | `1200:1200` (all interfaces) | `127.0.0.1:1200:1200` |
| `restart` | `always` | `unless-stopped` |
| Redis | default persistence | `--save '' --appendonly no` (cache only) |

The image is the same lightweight one upstream uses, pinned to a revision (see
below). The difference is that upstream pairs it with a `browserless` service,
while this deployment runs it alone and accepts the loss of browser-backed
routes.

### Settings versus the image defaults

| Setting | Image default | Here | Why |
|---|---|---|---|
| `CMD` | `npm run start` | `node dist/index.mjs` | Skips the npm wrapper, ~164MB less RSS |
| `NODE_OPTIONS` | unset (Node auto-sizes, 2144MB in this VM) | `--max-old-space-size=512 --max-http-header-size=32768` | Caps the heap; sees below |
| `REQUEST_TIMEOUT` | 30000 | 120000 | First Zhihu/Xiaohongshu renders take 60-90s |
| `CACHE_TYPE` | memory | redis | Cache survives container restarts |
| `shm_size` | 64MB | 1GB | Unused now; kept so switching back to a browser image is safe |
| `logging` | unlimited | `local`, `10m` × 3 | 30MB cap per container |
| `ports` | container 1200 | bound to loopback only | Not exposed on the LAN |
| `NODE_ENV`, `TZ` | production, Asia/Shanghai | same | No change |
| `LD_PRELOAD`, `ENTRYPOINT`, `WORKDIR` | libjemalloc, `dumb-init --`, `/app` | not overridden | No change |

`REQUEST_RETRY: 2` and `CACHE_EXPIRE: 300` are written out but equal the
RSSHub defaults, so they change nothing.

### Image versions are pinned, not rolling

Both images used to follow rolling tags, and that bit once: `diygod/rsshub`
was pulled again in the background, `:latest` moved to a newer build, and the
running container's image lost its tag entirely — `docker ps` showed a bare
image ID and there was nothing in git to explain it. Nothing was broken, but
the running build had silently changed.

| Service | Pinned to | Why this form |
|---|---|---|
| `rsshub` | `diygod/rsshub:a1c026c7ae0f...` | Revision tag. Upstream never republishes these, so it names exactly one build. Date tags do get republished — `2026-12-09` points at a *different* build than the one this started from. |
| `redis` | `redis:8-alpine` | Locks the major version but still takes 8.x patches. |

Pinning has a cost: route fixes stop arriving on their own. RSSHub routes break
whenever a target site changes, so this needs a deliberate upgrade habit rather
than a blind `docker compose pull`.

#### Upgrading

```bash
# 1. Find the current upstream release
curl -s 'https://hub.docker.com/v2/repositories/diygod/rsshub/tags?page_size=20' \
  | python3 -c 'import json,sys; [print(t["name"], t["last_updated"]) for t in json.load(sys.stdin)["results"]]'

# 2. Check the new build before touching the live container.
#    Do NOT use --env-file here: `docker run` keeps the single quotes in
#    .env.cookies while Compose strips them, which makes Zhihu return 403.
COOK=$(python3 -c "
for line in open('.env.cookies'):
    if line.startswith('ZHIHU_COOKIES='):
        print(line.split('=', 1)[1].strip().strip(chr(39)))
")
docker run -d --name rh-verify -p 127.0.0.1:1211:1200 \
  -e "ZHIHU_COOKIES=$COOK" -e CACHE_TYPE=memory \
  -e REQUEST_TIMEOUT=120000 -e NODE_OPTIONS='--max-old-space-size=512' \
  diygod/rsshub:<new-revision> node dist/index.mjs

# 3. Point check.sh at it and compare with the live instance
#    (BASE is the second positional argument, not an environment variable)
./check.sh urls.txt http://127.0.0.1:1211
docker rm -f rh-verify

# 4. Only after it passes, change the image line, then
docker compose up -d
```

Rolling back is a one-liner if a pinned build turns out to be worse:

```bash
docker tag rsshub-rollback:2026-12-09 diygod/rsshub:<bad-revision>
docker compose up -d --force-recreate rsshub
```

The `rsshub-rollback:*` tags point at the builds this deployment has run; keep
them out of `docker image prune`.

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
Peak observed memory was roughly 780MB with Chromium resident; the current
lightweight image sits around 333MB.

### Deliberately not changed

- **No UA override.** Pinning a Windows UA sets `config.isDefaultUA = false`,
  which disables RSSHub's per-request UA generation. Every Instagram request
  then returned 404 while Douyin failed identically with and without it. Leave
  `UA` unset.
- **No browser close-timeout patch.** Upstream hardcodes a 30s auto-close.
  With no browser in the image this is moot, and it was already the right call
  before: Zhihu, Douyin and Bilibili pass explicit `closeTimeout` values (0 or
  90s), so only Xiaohongshu's `util.ts` ever used the 30s default.
- **No bind mounts.** Cookies arrive through `env_file`, not a mount. Mounting
  a file at `/app/.env` would shadow image-provided settings; on the arm64
  chromium-bundled image that file carries
  `CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium`.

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

This is the current deployment. The lightweight `diygod/rsshub` image ships no
browser at all:

```
$ node -e 'import("patchright").then(...)'
LAUNCH FAILED: browserType.launch: Executable doesn't exist at
/app/node_modules/.cache/ms-playwright/chromium_headless_shell-1248/...
```

Measured against `urls.txt` with cookies loaded and no browser present:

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
| `/xiaohongshu/user/.../notes` | 503 — needs a browser |
| `/douyin/user/MS4w...` | 503 — needs a browser |

Everything except Xiaohongshu and Douyin works. Those two fail immediately with
`Executable doesn't exist`, not after a timeout, since there is no CDP endpoint
to wait on.

Zhihu works under Compose. A 403 in a hand-rolled test container usually means
the cookie was passed with `docker run --env-file`, which preserves the single
quotes in `.env.cookies` and invalidates the signed request. See the note in
"Upgrading" and the Known gaps section. Compose strips those quotes, so it is
unaffected.

Cost, same route set:

| | bundled | lightweight (current) |
|---|---|---|
| Image | 1.63GB | 649MB |
| Memory | ~777MB | ~333MB |

## Restoring a browser

Either put the browser back inside the image:

```yaml
    # replace the pinned revision with a bundled tag
    image: diygod/rsshub:chromium-bundled
```

Or keep this image and add a browserless sidecar —
`docker-compose.split.yml` already wires that up:

```bash
docker compose down
docker compose -f docker-compose.split.yml up -d
```

Both options make Xiaohongshu and Douyin work again. The first costs ~445MB more
memory; the second adds a service but lets the browser restart independently.

## Known gaps

- **Log rotation covers stdout only.** `max-size: 10m` applies to the Docker
  log driver. RSSHub also writes `/app/logs/combined.log` and `error.log` inside
  the container, which grow unbounded (28K after one day at default level).
- **No memory/CPU limits.** `Memory=0`, `NanoCpus=0`: the container may use the
  whole Docker VM. Fine for a single-user box, not for a shared host.
- **Xiaohongshu and Douyin are unavailable.** Both need a real browser, which
  this image does not have. See "Restoring a browser" above.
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
cd native && ./manage.sh start
```

Both bind `127.0.0.1:1200`, so stop one before starting the other.
