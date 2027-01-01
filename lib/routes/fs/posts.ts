import { config } from '@/config';
import type { Data, DataItem, Route } from '@/types';
import ofetch from '@/utils/ofetch';
import parser from '@/utils/rss-parser';
import { parseDate } from '@/utils/time';

const feedUrl = 'https://fs.blog/feed/';

const trailingCreditRegex = /<p>The post .*? appeared first on .*?<\/p>\s*$/i;

export const route: Route = {
    path: '/posts',
    name: 'Posts',
    example: '/fs/posts',
    categories: ['blog'],
    maintainers: ['xinming7'],
    features: {
        requireConfig: false,
        requirePuppeteer: false,
        antiCrawler: false,
        supportBT: false,
        supportPodcast: false,
        supportScihub: false,
    },
    radar: [
        {
            source: ['fs.blog'],
            target: '/posts',
        },
    ],
    handler,
    description: 'Parses the official RSS feed and outputs full article content.',
};

async function handler() {
    const feedXml = await ofetch<string, 'text'>(feedUrl, {
        responseType: 'text',
        headers: {
            'User-Agent': config.trueUA,
        },
    });
    const feed = await parser.parseString(feedXml);

    const items = feed.items.map(
        (item) =>
            ({
                title: item.title ?? item.link ?? 'Untitled',
                link: item.link,
                description: (item['content:encoded'] ?? item.content ?? item.contentSnippet)?.replace(trailingCreditRegex, '').trim(),
                pubDate: item.pubDate ? parseDate(item.pubDate) : undefined,
                author: item.creator,
            }) satisfies DataItem
    );

    return {
        title: feed.title ?? 'Farnam Street',
        link: feed.link ?? 'https://fs.blog/',
        description: feed.description,
        language: 'en',
        item: items,
    } satisfies Data;
}
