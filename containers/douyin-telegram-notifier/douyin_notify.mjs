#!/usr/bin/env node
/**
 * Douyin creator post updates -> Telegram notifications.
 *
 * Source priority:
 *   1. Local RSSHub /douyin/user/:uid
 *   2. If RSSHub fails, open the creator page with patchright + local Chrome and
 *      capture the signed post-list API response as a fallback.
 *
 * Note: the RSSHub Douyin route is sensitive to the browser UA. native/start.sh
 * pins a Windows Chrome UA; the default macOS UA triggers anti-bot checks and
 * returns empty JSON.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.NOTIFIER_CONFIG_DIR || BASE_DIR;
const CONFIG_FILE = process.env.DOUYIN_CONFIG || path.join(DATA_DIR, 'douyin_config.json');
const STATE_FILE = process.env.DOUYIN_STATE_FILE || path.join(DATA_DIR, 'douyin_notify_state.json');
const LOG_FILE = process.env.DOUYIN_LOG_FILE || path.join(DATA_DIR, 'douyin_notify.log');
const BILI_CONFIG_FILE = path.join(DATA_DIR, 'bili_config.json');
const LEASE_DIR = path.join(path.dirname(STATE_FILE), '.douyin_notify.lease');
const LEASE_OWNER_FILE = path.join(LEASE_DIR, 'owner.json');
const LEASE_HEARTBEAT_FILE = path.join(LEASE_DIR, 'heartbeat');
const LEASE_STALE_SECONDS = Math.max(60, Number(process.env.DOUYIN_NOTIFY_LEASE_STALE_SECONDS || 600));

const SEC_UID_RE = /MS4wLjABAAAA[0-9A-Za-z_-]+/;
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_RSSHUB_TIMEOUT_MS = 120_000;
const SEEN_LIMIT = 500;

function timestamp() {
    return new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    }).format(new Date());
}

function log(message) {
    const line = `[${timestamp()}] ${message}`;
    console.log(line);
    try {
        fs.appendFileSync(LOG_FILE, `${line}\n`, 'utf8');
    } catch {
        // Logging failures must not break the notification flow.
    }
}

function readJson(file, fallback = null) {
    try {
        if (!fs.existsSync(file)) return fallback;
        const text = fs.readFileSync(file, 'utf8').trim();
        return text ? JSON.parse(text) : fallback;
    } catch (error) {
        log(`⚠️ 读取 JSON 失败 ${path.basename(file)}: ${error.message}`);
        return fallback;
    }
}

function saveState(state) {
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, STATE_FILE);
}

function leaseAgeSeconds() {
    try {
        const target = fs.existsSync(LEASE_HEARTBEAT_FILE) ? LEASE_HEARTBEAT_FILE : LEASE_DIR;
        return Math.max(0, Date.now() / 1000 - fs.statSync(target).mtimeMs / 1000);
    } catch {
        return 0;
    }
}

function acquirePollLease() {
    for (let attempt = 0; attempt < 2; attempt++) {
        const token = randomUUID();
        try {
            fs.mkdirSync(LEASE_DIR);
        } catch (error) {
            if (error.code !== 'EEXIST' || leaseAgeSeconds() <= LEASE_STALE_SECONDS) return null;
            const staleDir = `${LEASE_DIR}.stale.${process.pid}.${Date.now()}`;
            try {
                fs.renameSync(LEASE_DIR, staleDir);
            } catch (renameError) {
                if (renameError.code === 'ENOENT') continue;
                return null;
            }
            fs.rmSync(staleDir, { recursive: true, force: true });
            log(`⚠️ 清理过期通知租约（超过 ${LEASE_STALE_SECONDS}s）`);
            continue;
        }

        try {
            fs.writeFileSync(
                LEASE_OWNER_FILE,
                JSON.stringify({
                    token,
                    pid: process.pid,
                    started_at: timestamp(),
                }),
                { encoding: 'utf8', mode: 0o600 }
            );
            fs.writeFileSync(LEASE_HEARTBEAT_FILE, '', { encoding: 'utf8', mode: 0o600 });
            return { token };
        } catch (error) {
            fs.rmSync(LEASE_DIR, { recursive: true, force: true });
            throw error;
        }
    }
    return null;
}

function refreshPollLease(lease) {
    try {
        const owner = JSON.parse(fs.readFileSync(LEASE_OWNER_FILE, 'utf8'));
        if (owner.token !== lease.token) return false;
        const now = new Date();
        fs.utimesSync(LEASE_HEARTBEAT_FILE, now, now);
        return true;
    } catch {
        return false;
    }
}

function releasePollLease(lease) {
    try {
        const owner = JSON.parse(fs.readFileSync(LEASE_OWNER_FILE, 'utf8'));
        if (owner.token === lease.token) fs.rmSync(LEASE_DIR, { recursive: true, force: true });
    } catch {
        // Another process may already have cleaned a stale lease.
    }
}

function loadState() {
    const state = readJson(STATE_FILE, null);
    if (!state || typeof state !== 'object') return { version: 1, feeds: {} };
    state.version ??= 1;
    state.feeds ??= {};
    return state;
}

function extractSecUid(value) {
    if (!value) return null;
    const match = String(value).match(SEC_UID_RE);
    return match ? match[0] : null;
}

function normalizeCreator(raw, index) {
    const creator = typeof raw === 'string' ? { sec_uid: raw } : raw;
    if (!creator || typeof creator !== 'object') {
        throw new Error(`creators[${index}] 不是对象`);
    }
    const secUid = extractSecUid(creator.sec_uid || creator.uid || creator.url || creator.share_url);
    if (!secUid) {
        throw new Error(`creators[${index}] 缺少有效的抖音 sec_uid（应以 MS4wLjABAAAA 开头）`);
    }
    return {
        secUid,
        name: String(creator.name || '').trim() || `抖音用户 ${secUid.slice(-6)}`,
        enabled: creator.enabled !== false,
    };
}

function loadAccessKey() {
    if (process.env.ACCESS_KEY) return process.env.ACCESS_KEY;
    const envFile = path.join(BASE_DIR, '..', '.env');
    try {
        if (!fs.existsSync(envFile)) return '';
        for (const rawLine of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || line.startsWith('#')) continue;
            const separator = line.indexOf('=');
            if (separator > 0 && line.slice(0, separator).trim() === 'ACCESS_KEY') {
                return line.slice(separator + 1).trim();
            }
        }
    } catch {
        // The access key is optional; a malformed local env file must not break config loading.
    }
    return '';
}

function loadConfig() {
    const cfg = readJson(CONFIG_FILE);
    if (!cfg || typeof cfg !== 'object') {
        throw new Error(`配置文件不存在或格式错误: ${CONFIG_FILE}`);
    }
    const accessKey = loadAccessKey();

    const creators = [];
    const seen = new Set();
    for (const [index, raw] of (cfg.creators || []).entries()) {
        try {
            const creator = normalizeCreator(raw, index);
            if (!creator.enabled) {
                log(`⏸️ 已跳过停用账号: ${creator.name}`);
                continue;
            }
            if (seen.has(creator.secUid)) {
                log(`⚠️ 忽略重复账号: ${creator.name}`);
                continue;
            }
            seen.add(creator.secUid);
            creators.push(creator);
        } catch (error) {
            log(`⚠️ ${error.message}`);
        }
    }

    return {
        ...cfg,
        creators,
        interval: Number(process.env.DOUYIN_POLL_INTERVAL || cfg.interval || 300),
        requestTimeoutMs: Number(cfg.request_timeout_ms || DEFAULT_TIMEOUT_MS),
        creatorDelayMs: Number(cfg.creator_delay_ms ?? 5000),
        fetchRetries: Math.max(1, Number(cfg.fetch_retries || 2)),
        rsshubRetries: Math.max(1, Number(cfg.rsshub_retries || 1)),
        useRsshub: cfg.use_rsshub !== false,
        rsshubBase: String(process.env.DOUYIN_RSSHUB_BASE || cfg.rsshub_base || 'http://127.0.0.1:1200').replace(/\/+$/, ''),
        rsshubAccessKey: accessKey,
        rsshubTimeoutMs: Number(cfg.rsshub_timeout_ms || DEFAULT_RSSHUB_TIMEOUT_MS),
        coverTimeoutMs: Number(cfg.cover_timeout_ms || 20_000),
    };
}

function resolveTelegramConfig(cfg) {
    const telegram = { ...(cfg.telegram || {}) };
    if (!telegram.token || !telegram.chat_id) {
        const biliCfg = readJson(BILI_CONFIG_FILE, {});
        if (biliCfg?.telegram) {
            telegram.token ||= biliCfg.telegram.token;
            telegram.chat_id ||= biliCfg.telegram.chat_id;
        }
    }
    telegram.token = process.env.DOUYIN_TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || telegram.token || '';
    telegram.chat_id = process.env.DOUYIN_TELEGRAM_CHAT_ID || process.env.TELEGRAM_CHAT_ID || telegram.chat_id || '';
    return telegram;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;');
}

function stripHtml(value) {
    return String(value ?? '').replace(/<[^>]*>/g, '').replaceAll('&nbsp;', ' ').trim();
}

function sanitizeTag(value) {
    let tag = String(value ?? '')
        .replace(/[\s\-·/\\|()（）\[\]【】.,，。:：;；!！?？'"“”‘’<>&]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
    if (!tag || /^\d+$/.test(tag)) tag = 'douyin';
    return tag;
}

function buildTags(cfg, creator) {
    const tagsCfg = cfg.tags || {};
    const tags = [tagsCfg.platform || '抖音', '作品', creator.name];
    for (const [group, secUids] of Object.entries(tagsCfg.groups || {})) {
        if (Array.isArray(secUids) && secUids.includes(creator.secUid)) tags.push(group);
    }
    const out = [];
    const seen = new Set();
    for (const tag of tags) {
        const clean = sanitizeTag(tag);
        if (!seen.has(clean)) {
            seen.add(clean);
            out.push(clean);
        }
    }
    return out.map((tag) => `#${tag}`).join(' ');
}

function formatMessage(item, creator, cfg) {
    const desc = stripHtml(item.desc) || '（无标题）';
    const title = desc.length > 1200 ? `${desc.slice(0, 1200)}…` : desc;
    const tags = buildTags(cfg, creator);
    let message = `🆕 <b>抖音作品更新</b>\n${tags}\n\n<b>${escapeHtml(title)}</b>`;
    const meta = [];
    if (item.createTime) meta.push(`📅 ${formatDate(item.createTime)}`);
    if (item.diggCount > 0) meta.push(`👍 ${new Intl.NumberFormat('zh-CN').format(item.diggCount)}`);
    if (meta.length) message += `\n\n${meta.join(' · ')}`;
    message += `\n\n<a href="${escapeHtml(item.link)}">查看作品 →</a>`;
    if (message.length > 3900) message = `${message.slice(0, 3880)}…`;
    return message;
}

function formatCaption(item, creator, cfg) {
    const desc = stripHtml(item.desc) || '（无标题）';
    const title = desc.length > 700 ? `${desc.slice(0, 700)}…` : desc;
    const meta = [];
    if (item.createTime) meta.push(`📅 ${formatDate(item.createTime)}`);
    if (item.diggCount > 0) meta.push(`👍 ${new Intl.NumberFormat('zh-CN').format(item.diggCount)}`);
    let caption = `🆕 <b>抖音作品更新</b>\n${buildTags(cfg, creator)}\n\n<b>${escapeHtml(title)}</b>`;
    if (meta.length) caption += `\n\n${meta.join(' · ')}`;
    return caption.length > 1000 ? `${caption.slice(0, 980)}…` : caption;
}

function telegramApiUrl(telegram, method) {
    return `https://api.telegram.org/bot${telegram.token}/${method}`;
}

async function parseTelegramResponse(response) {
    const raw = await response.text();
    let result;
    try {
        result = JSON.parse(raw);
    } catch {
        result = { ok: false, description: raw.slice(0, 300) };
    }
    if (!response.ok || !result.ok) {
        throw new Error(`Telegram API HTTP ${response.status}: ${result.description || raw.slice(0, 300)}`);
    }
    return result;
}

async function sendTelegram(text, telegram) {
    const response = await fetch(telegramApiUrl(telegram, 'sendMessage'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            chat_id: telegram.chat_id,
            text,
            parse_mode: 'HTML',
            disable_web_page_preview: false,
        }),
        signal: AbortSignal.timeout(30_000),
    });
    return parseTelegramResponse(response);
}

async function downloadImage(url, timeoutMs) {
    const response = await fetch(url, {
        headers: { 'User-Agent': DEFAULT_UA, Referer: 'https://www.douyin.com/' },
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`封面下载 HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 1024) throw new Error(`封面文件过小: ${bytes.length} bytes`);
    return bytes;
}

async function resolveCover(item, creator, cfg, getBrowser) {
    if (item.cover) return item.cover;
    // RSSHub sometimes omits the cover; fill it from the captured post list.
    let browser;
    try {
        browser = await getBrowser();
        const posts = await captureCreatorPosts(browser, creator, cfg);
        return posts.find((post) => post.id === item.id)?.cover || '';
    } catch {
        return '';
    } finally {
        await closeBrowser(browser);
    }
}

async function sendTelegramPhoto(item, creator, cfg, telegram, getBrowser) {
    if (!telegram.token || !telegram.chat_id) {
        throw new Error('Telegram token/chat_id 未配置');
    }
    const cover = await resolveCover(item, creator, cfg, getBrowser);
    if (!cover) {
        await sendTelegram(formatMessage(item, creator, cfg), telegram);
        return 'text';
    }

    try {
        const bytes = await downloadImage(cover, cfg.coverTimeoutMs || 20_000);
        const form = new FormData();
        form.append('chat_id', String(telegram.chat_id));
        form.append('caption', formatCaption(item, creator, cfg));
        form.append('parse_mode', 'HTML');
        form.append('reply_markup', JSON.stringify({
            inline_keyboard: [[{ text: '查看作品 →', url: item.link }]],
        }));
        const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
        const isWebp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57;
        const extension = isPng ? 'png' : isWebp ? 'webp' : 'jpg';
        const mimeType = isPng ? 'image/png' : isWebp ? 'image/webp' : 'image/jpeg';
        form.append('photo', new Blob([bytes], { type: mimeType }), `${item.id}.${extension}`);
        const response = await fetch(telegramApiUrl(telegram, 'sendPhoto'), {
            method: 'POST',
            body: form,
            signal: AbortSignal.timeout(30_000),
        });
        await parseTelegramResponse(response);
        return 'photo';
    } catch (error) {
        log(`⚠️ [${creator.name}] 封面发送失败，降级为文字: ${error.message}`);
        await sendTelegram(formatMessage(item, creator, cfg), telegram);
        return 'text';
    }
}

function launchOptions(cfg) {
    const browserCfg = cfg.browser || {};
    const options = {
        headless: browserCfg.headless !== false,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    };
    const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || browserCfg.executable_path;
    if (executablePath && fs.existsSync(executablePath)) options.executablePath = executablePath;
    return options;
}

async function launchBrowser(cfg) {
    // Load patchright only when RSSHub fails and the browser fallback is needed.
    const { chromium } = await import('patchright');
    const browser = await chromium.launch(launchOptions(cfg));
    log(`🌐 浏览器兜底已启动: ${browser.version()}`);
    return browser;
}

async function closeBrowser(browser) {
    if (!browser) return;
    await browser.close().catch(() => {});
}

function isRecent(post, cfg) {
    const maxAge = Number(cfg.max_post_age_seconds || 0);
    if (!maxAge) return true;
    if (!post.createTime) return false;
    return post.createTime >= Math.floor(Date.now() / 1000) - maxAge;
}

function formatDate(seconds) {
    if (!seconds) return '';
    const date = new Date(Number(seconds) * 1000);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date).replaceAll('/', '-');
}

function parsePosts(data) {
    if (!data || typeof data !== 'object') throw new Error('抖音接口返回空数据');
    if (data.status_code && data.status_code !== 0) {
        throw new Error(`抖音接口风控: ${data.status_code} ${data.status_msg || ''}`.trim());
    }
    if (!Array.isArray(data.aweme_list)) throw new Error('抖音接口没有 aweme_list');
    const seen = new Set();
    return data.aweme_list
        .filter((post) => post && post.aweme_id)
        .filter((post) => {
            const id = String(post.aweme_id);
            if (seen.has(id)) return false;
            seen.add(id);
            return true;
        })
        .map((post) => {
            const id = String(post.aweme_id);
            const type = Number(post.aweme_type || 0);
            const cover = post.video?.cover?.url_list?.[0] || post.video?.origin_cover?.url_list?.[0] || '';
            return {
                id,
                desc: String(post.desc || '').trim(),
                link: `https://www.douyin.com/${type === 68 ? 'note' : 'video'}/${id}`,
                cover,
                diggCount: Number(post.statistics?.digg_count || 0),
                createTime: Number(post.create_time || 0),
            };
        });
}

function decodeXml(value) {
    return String(value || '')
        .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
        .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&apos;', "'")
        .replaceAll('&nbsp;', ' ')
        .replaceAll('&amp;', '&');
}

function rssTag(block, tag) {
    const match = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
    return match ? decodeXml(match[1]).trim() : '';
}

function parseRssItems(xml) {
    const items = [];
    const seen = new Set();
    for (const match of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
        const block = match[1];
        const title = rssTag(block, 'title');
        const link = rssTag(block, 'link');
        const guid = rssTag(block, 'guid') || link;
        const description = rssTag(block, 'description');
        const pubDate = rssTag(block, 'pubDate');
        const parsedTime = pubDate ? Date.parse(pubDate) : Number.NaN;
        const id = (link.match(/\/(?:video|note)\/(\d+)/) || guid.match(/\/(?:video|note)\/(\d+)/))?.[1] || guid;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const coverMatch = description.match(/<img[^>]+src=["']([^"']+)["']/i);
        const cover = coverMatch ? decodeXml(decodeXml(coverMatch[1])) : '';
        items.push({
            id,
            desc: stripHtml(title || description),
            link: link || `https://www.douyin.com/video/${id}`,
            cover,
            diggCount: 0,
            createTime: Number.isNaN(parsedTime) ? 0 : Math.floor(parsedTime / 1000),
        });
    }
    return items;
}

async function fetchViaRsshub(creator, cfg) {
    const feedUrl = `${cfg.rsshubBase}/douyin/user/${encodeURIComponent(creator.secUid)}?limit=20`;
    let url = feedUrl;
    if (cfg.rsshubAccessKey) url += `&key=${encodeURIComponent(cfg.rsshubAccessKey)}`;
    const response = await fetch(url, {
        headers: { Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8' },
        signal: AbortSignal.timeout(cfg.rsshubTimeoutMs),
    });
    const text = await response.text();
    if (!response.ok) {
        const detail = stripHtml(text).slice(0, 200);
        throw new Error(`RSSHub HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
    }
    if (!text.includes('<rss') || !text.includes('<item')) {
        throw new Error('RSSHub 返回内容不是有效 RSS');
    }
    const posts = parseRssItems(text);
    if (posts.length === 0) throw new Error('RSSHub 返回 0 条作品');
    posts.firstPageIds = posts.map((post) => post.id).slice(0, SEEN_LIMIT);
    posts.hasNoCreateTime = posts.every((post) => !post.createTime);
    posts.source = 'RSSHub';
    posts.rsshubUrl = feedUrl;
    return posts;
}

function isPostsApi(url) {
    return url.includes('/aweme/v1/web/aweme/post/') || url.includes('/web/api/v2/aweme/post/');
}

async function captureInContext(browser, creator, cfg, profile) {
    const context = await browser.newContext(profile.context);
    const page = await context.newPage();
    page.setDefaultTimeout(cfg.requestTimeoutMs);
    let capturedText = '';
    let capturedUrl = '';
    page.on('request', (request) => {
        if (!capturedUrl && isPostsApi(request.url())) capturedUrl = request.url();
    });
    page.on('response', async (response) => {
        if (capturedText || !isPostsApi(response.url())) return;
        try {
            const text = await response.text();
            if (text.trim().startsWith('{')) capturedText = text;
        } catch {
            // Let the retry logic handle the failure.
        }
    });

    const waitForPayload = async () => {
        const deadline = Date.now() + Math.min(cfg.requestTimeoutMs, 15_000);
        while (Date.now() < deadline) {
            if (capturedText) return capturedText;
            await sleep(250);
        }
        return '';
    };

    try {
        const pageUrl = `https://${profile.host}/user/${creator.secUid}`;
        const navigation = await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: cfg.requestTimeoutMs });
        if (navigation && navigation.status() >= 400) {
            throw new Error(`${profile.label}页面 HTTP ${navigation.status()}`);
        }
        let text = await waitForPayload();

        const pageRetries = Math.max(1, Number(cfg.page_reloads ?? 2));
        for (let attempt = 0; !text && attempt < pageRetries; attempt++) {
            log(`↻ [${creator.name}] ${profile.label}作品列表为空，重新导航重试 ${attempt + 1}/${pageRetries}`);
            await sleep(1000);
            await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: Math.min(cfg.requestTimeoutMs, 20_000) });
            text = await waitForPayload();
        }

        if (!text && capturedUrl) {
            try {
                const replay = await page.evaluate(async (url) => {
                    const response = await fetch(url, { credentials: 'include' });
                    return { status: response.status, text: await response.text() };
                }, capturedUrl);
                if (replay.text.trim().startsWith('{')) text = replay.text;
            } catch {
                // Preserve the empty-response error.
            }
        }

        if (!text.trim()) {
            throw new Error(capturedUrl ? `${profile.label}接口持续返回空响应（页面可能被风控）` : `${profile.label}未捕获到作品列表接口`);
        }
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            throw new Error(`${profile.label}接口返回非 JSON（页面可能被风控）`);
        }
        const posts = parsePosts(data);
        if (!data.aweme_list.some((post) => post && post.create_time)) {
            posts.hasNoCreateTime = true;
        }
        posts.source = '浏览器兜底';
        // The first page can include an old post after pinned posts; use its IDs as the baseline.
        posts.firstPageIds = data.aweme_list
            .filter((post) => post && post.aweme_id)
            .map((post) => String(post.aweme_id))
            .slice(0, SEEN_LIMIT);
        return posts;
    } finally {
        await context.close().catch(() => {});
    }
}

async function captureCreatorPosts(browser, creator, cfg) {
    const desktop = {
        label: 'PC ',
        host: 'www.douyin.com',
        context: {
            userAgent: cfg.user_agent || DEFAULT_UA,
            viewport: { width: 1280, height: 720 },
            locale: 'zh-CN',
            timezoneId: 'Asia/Shanghai',
        },
    };
    const mobile = {
        label: '移动版 ',
        host: 'm.douyin.com/share',
        context: {
            userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36',
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
            locale: 'zh-CN',
            timezoneId: 'Asia/Shanghai',
        },
    };

    if (process.env.DOUYIN_FORCE_MOBILE === '1') {
        return captureInContext(browser, creator, cfg, mobile);
    }

    try {
        return await captureInContext(browser, creator, cfg, desktop);
    } catch (desktopError) {
        log(`⚠️ [${creator.name}] PC 页面抓取失败，切换移动版: ${desktopError.message}`);
        return captureInContext(browser, creator, cfg, mobile);
    }
}

async function fetchCreatorPosts(getBrowser, creator, cfg) {
    if (cfg.useRsshub) {
        let rsshubError;
        for (let attempt = 1; attempt <= cfg.rsshubRetries; attempt++) {
            try {
                const posts = await fetchViaRsshub(creator, cfg);
                if (posts.length === 0) throw new Error('RSSHub 作品列表为空');
                return posts;
            } catch (error) {
                rsshubError = error;
                log(`⚠️ [${creator.name}] RSSHub 第 ${attempt}/${cfg.rsshubRetries} 次失败: ${error.message}`);
                if (attempt < cfg.rsshubRetries) await sleep(1000);
            }
        }
        log(`⚠️ [${creator.name}] RSSHub 不可用，切换浏览器兜底: ${rsshubError.message}`);
    }

    let lastError;
    for (let attempt = 1; attempt <= cfg.fetchRetries; attempt++) {
        let browser;
        try {
            browser = await getBrowser();
            const posts = await captureCreatorPosts(browser, creator, cfg);
            if (posts.length === 0) throw new Error('作品列表为空');
            return posts;
        } catch (error) {
            lastError = error;
            log(`⚠️ [${creator.name}] 浏览器兜底第 ${attempt}/${cfg.fetchRetries} 次失败: ${error.message}`);
            if (attempt < cfg.fetchRetries) await sleep(3000);
        } finally {
            // Close the browser after each fetch to avoid Chromium process buildup.
            await closeBrowser(browser);
        }
    }
    throw lastError;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runOnce(getBrowser, cfg, telegram, dryRun, releaseBrowser = async () => {}) {
    if (cfg.creators.length === 0) {
        log('💤 尚未配置抖音创作者，请在 douyin_config.json 的 creators 中添加 sec_uid');
        return;
    }

    const lease = acquirePollLease();
    if (!lease) {
        log('⏭️ 已有另一个通知器持有租约，本轮跳过');
        return;
    }

    const state = loadState();
    let pushed = 0;
    let failed = 0;

    try {
        for (const [index, creator] of cfg.creators.entries()) {
            if (!refreshPollLease(lease)) throw new Error('通知租约已丢失，停止本轮投递');
            try {
                const posts = await fetchCreatorPosts(getBrowser, creator, cfg);
                if (!refreshPollLease(lease)) throw new Error('通知租约已丢失，停止本轮投递');
                const feed = state.feeds[creator.secUid] || { initialized: false, seen: [] };
                feed.seen = Array.isArray(feed.seen) ? feed.seen : [];

                if (!feed.initialized) {
                    const recent = posts.filter((post) => isRecent(post, cfg));
                    feed.initialized = true;
                    feed.seen = recent.map((post) => post.id).slice(0, SEEN_LIMIT);
                    feed.recent_ids = [...feed.seen];
                    feed.baseline_ids = (posts.firstPageIds || posts.map((post) => post.id)).slice(0, SEEN_LIMIT);
                    state.feeds[creator.secUid] = feed;
                    saveState(state);
                    log(`✅ [${creator.name}] 初始化完成，记录 ${recent.length} 条近期作品（不推送）`);
                    continue;
                }

                const seen = new Set(feed.seen);
                const baselineIds = new Set(feed.baseline_ids || []);
                const firstPageIds = posts.firstPageIds || posts.map((post) => post.id);
                const firstPageNewIds = new Set(firstPageIds.filter((id) => !baselineIds.has(id)));
                // Trust only IDs present on the first page and absent from the baseline.
                // When a publish time exists, enforce max_post_age_seconds so pinned old posts
                // are not treated as new. RSSHub posts use this age filter; browser fallback
                // posts without timestamps rely on first-page-new IDs only.
                const newPosts = posts
                    .filter((post) => !seen.has(post.id))
                    .filter((post) => firstPageNewIds.has(post.id))
                    .filter((post) => (posts.source === 'RSSHub' ? isRecent(post, cfg) : true))
                    .reverse();
                if (newPosts.length === 0) {
                    log(`💤 [${creator.name}] 无新作品（${posts.source || '未知来源'}，共 ${posts.length} 条）`);
                    continue;
                }

                log(`🆕 [${creator.name}] 发现 ${newPosts.length} 条新作品（${posts.source || '未知来源'}）`);
                for (const post of newPosts) {
                    if (dryRun) {
                        log(`[dry-run] [${creator.name}] 将推送: ${post.desc.slice(0, 80) || post.id}`);
                        log(stripHtml(formatCaption(post, creator, cfg)).slice(0, 800));
                        log(`封面: ${post.cover ? '有' : '无'}`);
                        continue;
                    }
                    try {
                        if (!refreshPollLease(lease)) throw new Error('通知租约已丢失，停止本轮投递');
                        const delivery = await sendTelegramPhoto(post, creator, cfg, telegram, getBrowser);
                        if (!refreshPollLease(lease)) throw new Error('通知租约已丢失，停止本轮投递');
                        feed.seen = [...feed.seen, post.id].slice(-SEEN_LIMIT);
                        feed.baseline_ids = [...new Set([...(feed.baseline_ids || []), post.id])].slice(-SEEN_LIMIT);
                        feed.recent_ids = [...new Set([...(feed.recent_ids || []), post.id])].slice(-SEEN_LIMIT);
                        state.feeds[creator.secUid] = feed;
                        saveState(state);
                        pushed++;
                        log(`📤 [${creator.name}] 已推送（${delivery === 'photo' ? '图片' : '文字'}）: ${post.desc.slice(0, 60) || post.id}`);
                    } catch (error) {
                        failed++;
                        log(`❌ [${creator.name}] 推送失败 ${post.id}: ${error.message}`);
                    }
                }
            } catch (error) {
                failed++;
                log(`❌ [${creator.name}] 抓取失败: ${error.message}`);
            }

            // Release the browser after each creator to avoid accumulating Chromium processes.
            await releaseBrowser();

            if (index < cfg.creators.length - 1 && cfg.creatorDelayMs > 0) {
                if (!refreshPollLease(lease)) throw new Error('通知租约已丢失，停止本轮投递');
                await sleep(cfg.creatorDelayMs);
            }
        }

        if (pushed || failed) log(`✅ 本轮推送 ${pushed} 条，失败 ${failed} 项`);
    } finally {
        releasePollLease(lease);
    }
}

async function main() {
    const args = new Set(process.argv.slice(2));
    const dryRun = args.has('--dry-run');
    const once = args.has('--once');
    const cfg = loadConfig();
    const telegram = resolveTelegramConfig(cfg);
    const interval = Math.max(30, Number(cfg.interval) || 300);

    log(`🚀 抖音推送启动：${cfg.creators.length} 个创作者，间隔=${interval}s${dryRun ? '（dry-run）' : ''}`);
    for (const creator of cfg.creators) {
        log(`   📡 ${creator.name}: ${creator.secUid}`);
    }
    if (!telegram.token || !telegram.chat_id) {
        log('⚠️ Telegram token/chat_id 未配置；抓取可运行，但无法推送');
    }

    let browser = null;
    let stopping = false;
    const getBrowser = async () => {
        if (!browser || !browser.isConnected()) browser = await launchBrowser(cfg);
        return browser;
    };
    const shutdown = async () => {
        if (stopping) return;
        stopping = true;
        if (browser) await browser.close().catch(() => {});
        process.exit(0);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);

    try {
        if (once) {
            await runOnce(getBrowser, cfg, telegram, dryRun, async () => {
                await closeBrowser(browser);
                browser = null;
            });
            return;
        }

        while (!stopping) {
            if (cfg.creators.length > 0) {
                try {
                    await runOnce(getBrowser, cfg, telegram, dryRun, async () => {
                        await closeBrowser(browser);
                        browser = null;
                    });
                } catch (error) {
                    log(`❌ 未预期错误: ${error.message}`);
                }
            } else {
                log('💤 尚未配置抖音创作者，等待配置后重启服务');
            }
            const jitter = Math.floor(Math.random() * 20);
            await sleep((interval + jitter) * 1000);
        }
    } finally {
        if (browser) await browser.close().catch(() => {});
    }
}

main().catch((error) => {
    log(`❌ 启动失败: ${error.stack || error.message}`);
    process.exit(1);
});
