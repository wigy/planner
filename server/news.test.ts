import { describe, expect, it } from 'vitest'
import { buildDigest, group, parseFeed, parseSections, readPicks, type FeedItem } from './news.ts'

const rss = `<?xml version="1.0"?><rss><channel><title><![CDATA[Example News | Front page]]></title>
<item><title><![CDATA[Bridge opens <b>early</b>]]></title><link>https://news.example.com/a</link>
<description>&lt;p&gt;The bridge opened a week &amp;amp; a day early.&lt;/p&gt;</description><pubDate>Mon, 30 Nov 2026 08:00:00 GMT</pubDate></item>
<item><title>No link here</title></item>
<item><title>Rates held - Other Outlet</title><link>https://agg.example.com/x</link><source url="https://other.example.com">Other Outlet</source></item>
</channel></rss>`

const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Example</title>
<entry><title type="html">Chips &amp; boards</title><link rel="replies" href="https://atom.example.com/c"/><link href="https://atom.example.com/e1"/>
<summary>Short.</summary><updated>2026-11-30T07:00:00Z</updated></entry></feed>`

describe('feeds', () => {
  it('reads RSS: CDATA, escaped HTML, the aggregator outlet; items without a link are dropped', () => {
    expect(parseFeed(rss)).toEqual([
      { title: 'Bridge opens early', text: 'The bridge opened a week & a day early.', url: 'https://news.example.com/a', source: 'Example News', published: '2026-11-30T08:00:00.000Z' },
      { title: 'Rates held', text: '', url: 'https://agg.example.com/x', source: 'Other Outlet', published: null },
    ])
  })

  it('reads Atom, taking the alternate link, and a name given for the feed', () => {
    expect(parseFeed(atom, 'Atoms')).toEqual([{ title: 'Chips & boards', text: 'Short.', url: 'https://atom.example.com/e1', source: 'Atoms', published: '2026-11-30T07:00:00.000Z' }])
  })

  it('reads the sections file, a feed as a URL or with a name', () => {
    expect(parseSections('[{"name": " World ", "feeds": ["https://a.example.com/rss", {"url": "https://b.example.com/rss", "name": "B"}]}]')).toEqual([
      { name: 'World', feeds: [{ url: 'https://a.example.com/rss' }, { url: 'https://b.example.com/rss', name: 'B' }] },
    ])
    expect(() => parseSections('[{"name": "World", "feeds": []}]')).toThrow()
    expect(() => parseSections('[{"name": "World", "feeds": ["ftp://x"]}]')).toThrow()
    expect(() => parseSections('{}')).toThrow()
  })
})

const item = (title: string, source: string, published: string | null = null): FeedItem => ({ title, text: '', url: `https://x.example.com/${encodeURIComponent(title)}`, source, published })

describe('stories', () => {
  it('groups close items, newest first, and keeps every item apart without vectors', () => {
    const items = [item('a1', 'A', '2026-11-30T01:00:00Z'), item('b', 'B', '2026-11-30T02:00:00Z'), item('a2', 'C', '2026-11-30T03:00:00Z')]
    const vectors = [
      [1, 0],
      [0, 1],
      [0.95, 0.1],
    ]
    const stories = group(items, vectors)
    expect(stories.map((s) => s.items.map((i) => i.title))).toEqual([['a2', 'a1'], ['b']])
    expect(group(items, null)).toHaveLength(3)
  })

  it('keeps the valid picks only: known ids, once each, with a headline', () => {
    const stories = group([item('a', 'A'), item('b', 'B')], null)
    const picks = readPicks(
      {
        stories: [
          { id: 1, headline: ' B happened ', summary: 'It did.' },
          { id: 1, headline: 'again', summary: '' },
          { id: 7, headline: 'unknown', summary: '' },
          { id: 0, headline: '', summary: 'no headline' },
          { id: 0, headline: 'A happened', summary: 'Yes.' },
        ],
      },
      stories,
      5,
    )
    expect(picks.map((p) => p.item)).toEqual([
      { headline: 'B happened', summary: 'It did.', url: stories[1].lead.url, source: 'B', published: null, outlets: 1 },
      { headline: 'A happened', summary: 'Yes.', url: stories[0].lead.url, source: 'A', published: null, outlets: 1 },
    ])
    expect(() => readPicks({ nope: 1 }, stories, 5)).toThrow()
  })
})

describe('digest', () => {
  it('builds each section, skips a failing feed, and does not repeat a story in a later section', async () => {
    const now = Date.parse('2026-11-30T12:00:00Z')
    const feeds: Record<string, string> = {
      'https://home.example.com/rss': `<rss><channel><title>Home</title>
        <item><title>Election abroad</title><link>https://home.example.com/1</link><pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate></item>
        <item><title>Old news</title><link>https://home.example.com/2</link><pubDate>Thu, 26 Nov 2026 10:00:00 GMT</pubDate></item></channel></rss>`,
      'https://world.example.com/rss': `<rss><channel><title>World</title>
        <item><title>Election result abroad</title><link>https://world.example.com/1</link></item>
        <item><title>Summit ends</title><link>https://world.example.com/2</link></item></channel></rss>`,
    }
    const fetchFn = (async (url: string) => (feeds[url] ? new Response(feeds[url]) : new Response('', { status: 503 }))) as unknown as typeof fetch
    const model = {
      embed: async (texts: string[]) => texts.map((t) => (t.includes('Election') ? [1, 0] : [0, 1])),
      // Picks every candidate, in order.
      chat: async (_system: string, user: string) => {
        return { stories: [...user.matchAll(/^\[(\d+)\] (.*)$/gm)].map((m) => ({ id: Number(m[1]), headline: m[2], summary: '' })) }
      },
    }
    const log: string[] = []
    const cfg = {
      ollamaUrl: '',
      model: '',
      embedModel: '',
      perSection: 5,
      sections: [
        { name: 'Home', feeds: [{ url: 'https://home.example.com/rss' }, { url: 'https://down.example.com/rss' }] },
        { name: 'World', feeds: [{ url: 'https://world.example.com/rss' }] },
      ],
    }
    const d = await buildDigest(cfg, model, fetchFn, now, (t) => log.push(t))
    expect(d.sections.map((s) => [s.name, s.items.map((i) => i.headline)])).toEqual([
      ['Home', ['Election abroad']],
      ['World', ['Summit ends']],
    ])
    expect(log).toEqual(['news feed https://down.example.com/rss failed: HTTP 503'])
  })
})
