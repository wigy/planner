// The news digest on Today: RSS and Atom feeds, grouped into stories and picked and
// summarised by a local model (Ollama).
//
// For each section of the feeds file:
//   1. fetch its feeds and keep the items of the last day and a half;
//   2. embed the items (NEWS_EMBED_MODEL) and group the ones about the same story, so a story
//      carried by many outlets counts as one, and the count says how big it is;
//   3. hand the biggest and newest stories to the model (NEWS_MODEL), which picks the few that
//      matter and writes a headline and a sentence for each, in English.
// A story picked in an earlier section is not repeated in a later one. The digest is kept in
// the settings table and rebuilt every few hours; the page only ever reads the stored one.

import type { NewsDigest, NewsItem } from '../shared/types.ts'
import { type Db, get, run } from './db.ts'

/** A feed, and optionally the outlet's name to show (otherwise the feed's own title). */
export type Feed = { url: string; name?: string }

export type NewsSection = { name: string; feeds: Feed[] }

export type NewsConfig = {
  ollamaUrl: string
  model: string
  embedModel: string
  sections: NewsSection[]
  /** Stories per section. */
  perSection: number
}

/** One item of a feed. */
export type FeedItem = { title: string; text: string; url: string; source: string; published: string | null }

type Story = { lead: FeedItem; items: FeedItem[]; vectors: number[][] }

const MAX_AGE_MS = 36 * 3600_000
const PER_FEED = 40
/** Stories offered to the model per section. */
const CANDIDATES = 30
/**
 * Cosine similarity (bge-m3) from which two items are taken to be the same story. Measured on
 * live feeds: the same event from two outlets, or in two languages, scores 0.67–0.90; unrelated
 * items stay under 0.55.
 */
export const SAME_STORY = 0.68

// ---- feeds

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

/** Plain text of an element's content: CDATA unwrapped, entities decoded, markup dropped. */
function plain(s: string): string {
  const raw = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c: string) => c.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
  // Once for the XML, and once more for HTML that was escaped into it.
  const once = decode(raw.replace(/<[^>]*>/g, ' '))
  return decode(once.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function element(block: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(block)
  return m ? m[1] : null
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag)
  return m ? decode(m[2] ?? m[3]) : null
}

function instant(s: string | null): string | null {
  if (!s) return null
  const t = Date.parse(plain(s))
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

/** A feed's name, short: "Yle News | Yle Uutiset" is "Yle News". */
function shortName(s: string): string {
  return s.split(/\s+[|–—]\s+|\s+-\s+/)[0].replace(/:.*$/, '').trim()
}

/** The items of an RSS or Atom document. Items without a title or a web link are left out. */
export function parseFeed(xml: string, name?: string): FeedItem[] {
  const head = xml.split(/<(?:item|entry)[\s>]/i)[0]
  const feedName = name ?? shortName(plain(element(head, 'title') ?? ''))
  const blocks = xml.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/gi) ?? []
  const out: FeedItem[] = []
  for (const b of blocks) {
    let title = plain(element(b, 'title') ?? '')
    let url = ''
    const links = b.match(/<link\b[^>]*>/gi) ?? []
    const atom = links.find((l) => /href=/i.test(l) && (!/rel=/i.test(l) || /rel=["']alternate["']/i.test(l)))
    if (atom) url = attr(atom, 'href') ?? ''
    else url = plain(element(b, 'link') ?? '')
    if (!/^https?:\/\//.test(url)) url = plain(element(b, 'guid') ?? '')
    if (!title || !/^https?:\/\//.test(url)) continue
    // Aggregators (Google News) name the outlet of each item, and append it to the title.
    let source = feedName
    const outlet = element(b, 'source')
    if (outlet && plain(outlet)) {
      source = plain(outlet)
      if (title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3)).trim()
    }
    const text = plain(element(b, 'description') ?? element(b, 'summary') ?? element(b, 'content') ?? '')
    const published = instant(element(b, 'pubDate') ?? element(b, 'published') ?? element(b, 'updated') ?? element(b, 'dc:date'))
    out.push({ title, text: text === title ? '' : text.slice(0, 400), url, source, published })
  }
  return out
}

async function fetchFeed({ url, name }: Feed, fetchFn: typeof fetch): Promise<FeedItem[]> {
  const res = await fetchFn(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; planner news digest)' }, signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return parseFeed(await res.text(), name).slice(0, PER_FEED)
}

// ---- stories

function cosine(a: number[], b: number[]): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

function near(s: Story, v: number[]): boolean {
  return s.vectors.some((w) => cosine(w, v) >= SAME_STORY)
}

/**
 * Items grouped into stories, newest item first in each. Without vectors every item is its
 * own story. An item joins the first story it is close enough to any item of.
 */
export function group(items: FeedItem[], vectors: number[][] | null): Story[] {
  const order = items.map((_, i) => i).sort((a, b) => (items[b].published ?? '').localeCompare(items[a].published ?? ''))
  const stories: Story[] = []
  for (const i of order) {
    const v = vectors?.[i]
    const same = v ? stories.find((s) => near(s, v)) : undefined
    if (same && v) {
      same.items.push(items[i])
      same.vectors.push(v)
    } else stories.push({ lead: items[i], items: [items[i]], vectors: v ? [v] : [] })
  }
  return stories
}

function outlets(s: Story): number {
  return new Set(s.items.map((i) => i.source)).size
}

/** The stories worth showing the model: the most widely carried first, then the newest. */
export function candidates(stories: Story[], n = CANDIDATES): Story[] {
  return [...stories].sort((a, b) => outlets(b) - outlets(a) || (b.lead.published ?? '').localeCompare(a.lead.published ?? '')).slice(0, n)
}

// ---- the model

type Ollama = {
  embed(texts: string[]): Promise<number[][]>
  chat(system: string, user: string, schema: object): Promise<unknown>
}

export function ollama(cfg: Pick<NewsConfig, 'ollamaUrl' | 'model' | 'embedModel'>, fetchFn: typeof fetch = fetch): Ollama {
  const base = cfg.ollamaUrl.replace(/\/$/, '')
  const post = async (path: string, body: object, timeoutMs: number) => {
    const res = await fetchFn(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`Ollama ${path}: HTTP ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`)
    return res.json() as Promise<Record<string, unknown>>
  }
  return {
    async embed(texts) {
      const out = await post('/api/embed', { model: cfg.embedModel, input: texts }, 120_000)
      const v = out.embeddings
      if (!Array.isArray(v) || v.length !== texts.length) throw new Error('Ollama /api/embed: unexpected answer')
      return v as number[][]
    },
    async chat(system, user, schema) {
      const out = await post(
        '/api/chat',
        {
          model: cfg.model,
          stream: false,
          think: false,
          format: schema,
          options: { temperature: 0.2, num_ctx: 16384 },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        },
        600_000,
      )
      const content = (out.message as { content?: unknown } | undefined)?.content
      if (typeof content !== 'string') throw new Error('Ollama /api/chat: no message')
      return JSON.parse(content)
    },
  }
}

const PICK_SCHEMA = {
  type: 'object',
  properties: {
    stories: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'integer' }, headline: { type: 'string' }, summary: { type: 'string' } },
        required: ['id', 'headline', 'summary'],
      },
    },
  },
  required: ['stories'],
}

function hoursAgo(iso: string | null, now: number): string {
  if (!iso) return ''
  const h = Math.max(0, Math.round((now - Date.parse(iso)) / 3600_000))
  return `, ${h} h ago`
}

export function pickPrompt(section: string, others: string[], list: Story[], n: number, now: number): { system: string; user: string } {
  const system = [
    `You edit a short news digest. From the candidate stories of the section "${section}", pick the ${n} that matter most to a well-informed reader following ${section}.`,
    others.length > 0
      ? `The digest also has the sections ${others.map((o) => `"${o}"`).join(', ')}. Pick only stories that belong in "${section}"; a story that is mainly about another section's subject belongs there, even when the outlet is one of this section's.`
      : '',
    'Prefer events with consequences: politics, the economy, conflicts, science, major technology and companies, disasters, important court rulings.',
    'Leave out opinion pieces, quizzes, adverts, sports results, celebrity news and minor local crime, unless nothing better is there. Pick different stories, never two about the same thing.',
    'For each, write in English (translate when the candidate is in another language): a headline of at most 10 words, and one plain sentence of at most 30 words that says what happened.',
    'Use only facts in the candidate text; do not add any. Answer with JSON: {"stories": [{"id", "headline", "summary"}]}, the most important first.',
  ]
    .filter(Boolean)
    .join('\n')
  const user = list
    .map((s, i) => {
      const extra = s.items.length > 1 ? s.items.slice(1, 3).map((x) => ` / ${x.title}`).join('') : ''
      return `[${i}] ${s.lead.title}${extra}\n${s.lead.text.slice(0, 280)}\n(${s.lead.source}; ${outlets(s)} outlet${outlets(s) === 1 ? '' : 's'}${hoursAgo(s.lead.published, now)})`
    })
    .join('\n\n')
  return { system, user }
}

/** The model's picks as items: unknown ids, repeats and empty texts are dropped. */
export function readPicks(answer: unknown, list: Story[], n: number): { story: Story; item: NewsItem }[] {
  const picks = (answer as { stories?: unknown })?.stories
  if (!Array.isArray(picks)) throw new Error('the model gave no stories')
  const seen = new Set<number>()
  const out: { story: Story; item: NewsItem }[] = []
  for (const p of picks as Record<string, unknown>[]) {
    const id = p?.id
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id >= list.length || seen.has(id)) continue
    const headline = typeof p.headline === 'string' ? p.headline.trim() : ''
    const summary = typeof p.summary === 'string' ? p.summary.trim() : ''
    if (!headline) continue
    seen.add(id)
    const s = list[id]
    const newest = s.items.map((x) => x.published).filter((x): x is string => !!x).sort().pop() ?? null
    out.push({ story: s, item: { headline, summary, url: s.lead.url, source: s.lead.source, published: newest, outlets: outlets(s) } })
    if (out.length === n) break
  }
  return out
}

// ---- the digest

export type BuildLog = (text: string) => void

export async function buildDigest(cfg: NewsConfig, model: Ollama, fetchFn: typeof fetch = fetch, now = Date.now(), log: BuildLog = () => {}): Promise<NewsDigest> {
  const digest: NewsDigest = { builtAt: new Date(now).toISOString(), sections: [] }
  const shown: Story[] = []
  for (const section of cfg.sections) {
    const fetched = await Promise.all(
      section.feeds.map((feed) =>
        fetchFeed(feed, fetchFn).catch((err) => {
          log(`news feed ${feed.url} failed: ${String((err as Error).message ?? err)}`)
          return [] as FeedItem[]
        }),
      ),
    )
    const items = fetched.flat().filter((i) => !i.published || now - Date.parse(i.published) < MAX_AGE_MS)
    if (items.length === 0) {
      digest.sections.push({ name: section.name, items: [] })
      continue
    }
    let vectors: number[][] | null = null
    try {
      vectors = await model.embed(items.map((i) => `${i.title}. ${i.text.slice(0, 200)}`))
    } catch (err) {
      log(`news embedding failed, stories not grouped: ${String((err as Error).message ?? err)}`)
    }
    // Stories already in an earlier section are not offered again.
    const fresh = group(items, vectors).filter((s) => !shown.some((p) => s.vectors.some((v) => near(p, v))))
    const list = candidates(fresh)
    const others = cfg.sections.filter((s) => s !== section).map((s) => s.name)
    const { system, user } = pickPrompt(section.name, others, list, cfg.perSection, now)
    const picks = readPicks(await model.chat(system, user, PICK_SCHEMA), list, cfg.perSection)
    shown.push(...picks.map((p) => p.story))
    digest.sections.push({ name: section.name, items: picks.map((p) => p.item) })
  }
  return digest
}

function feed(f: unknown): Feed | null {
  const x = (typeof f === 'string' ? { url: f } : f) as Record<string, unknown> | null
  if (typeof x?.url !== 'string' || !/^https?:\/\//.test(x.url)) return null
  if (x.name !== undefined && (typeof x.name !== 'string' || !x.name.trim())) return null
  return x.name ? { url: x.url, name: (x.name as string).trim() } : { url: x.url }
}

/**
 * The sections of a feeds file: `[{"name": "World", "feeds": ["https://…", {"url": "https://…",
 * "name": "Outlet"}]}, …]`.
 */
export function parseSections(json: string): NewsSection[] {
  const v = JSON.parse(json) as unknown
  if (!Array.isArray(v)) throw new Error('the news feeds file must hold an array of sections')
  return v.map((s, i) => {
    const x = s as Record<string, unknown>
    const feeds = Array.isArray(x?.feeds) ? x.feeds.map(feed) : []
    if (typeof x?.name !== 'string' || !x.name.trim() || feeds.length === 0 || feeds.some((f) => !f)) {
      throw new Error(`news section ${i + 1}: needs a name and a list of feeds, each a URL or {url, name}`)
    }
    return { name: x.name.trim(), feeds: feeds as Feed[] }
  })
}

const KEY = 'news.digest'

export function storedDigest(db: Db): NewsDigest | null {
  const row = get<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?', KEY)
  return row ? (JSON.parse(row.value) as NewsDigest) : null
}

export function storeDigest(db: Db, d: NewsDigest) {
  run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', KEY, JSON.stringify(d))
}
