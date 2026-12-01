import { describe, expect, it } from 'vitest'
import { meccgNotifications } from './notifications.ts'

const cfg = { url: 'https://meccg.test/', key: 'k3y' }

/** A fake ai-meccg answering the two paths; a status of 0 throws as an unreachable server would. */
function fake(mail: [number, unknown], requests: [number, unknown]) {
  const calls: { url: string; auth: string | null }[] = []
  const fn = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), auth: new Headers(init?.headers).get('authorization') })
    const [status, body] = String(url).endsWith('/unread') ? mail : requests
    if (status === 0) throw new TypeError('fetch failed')
    return new Response(JSON.stringify(body), { status })
  }) as typeof fetch
  return { fn, calls }
}

const reqs = (n: number) => ({ requests: Array.from({ length: n }, (_, i) => ({ id: String(i) })) })

describe('ai-meccg notifications', () => {
  it('asks for the admin box and the requests with the master key', async () => {
    const { fn, calls } = fake([200, { unreadCount: 0 }], [200, reqs(0)])
    expect(await meccgNotifications(cfg, fn)()).toEqual([])
    expect(calls).toEqual([
      { url: 'https://meccg.test/api/system/mail/admin/unread', auth: 'Bearer k3y' },
      { url: 'https://meccg.test/api/system/ai-requests', auth: 'Bearer k3y' },
    ])
  })

  it('counts unread admin mail with a link, and requests only past ten', async () => {
    expect(await meccgNotifications(cfg, fake([200, { unreadCount: 1 }], [200, reqs(10)]).fn)()).toEqual([
      { id: 'meccg-mail', level: 'info', text: '1 unread message in the ai-meccg admin box', url: 'https://meccg.test' },
    ])
    expect(await meccgNotifications(cfg, fake([200, { unreadCount: 3 }], [200, reqs(11)]).fn)()).toEqual([
      { id: 'meccg-mail', level: 'info', text: '3 unread messages in the ai-meccg admin box', url: 'https://meccg.test' },
      { id: 'meccg-requests', level: 'warning', text: '11 unhandled requests in ai-meccg', url: 'https://meccg.test' },
    ])
  })

  it('turns a source that cannot be read into an error notification, and keeps the other', async () => {
    const list = await meccgNotifications(cfg, fake([0, null], [403, { error: 'Invalid master key' }]).fn)()
    expect(list.map((n) => [n.id, n.level, n.text])).toEqual([
      ['meccg-mail', 'error', 'ai-meccg admin mail could not be read: fetch failed'],
      ['meccg-requests', 'error', 'ai-meccg requests could not be read: HTTP 403'],
    ])
    const half = await meccgNotifications(cfg, fake([200, { nope: 1 }], [200, reqs(12)]).fn)()
    expect(half.map((n) => n.level)).toEqual(['error', 'warning'])
  })

  it('caches an answer for a minute', async () => {
    let t = 0
    const { fn, calls } = fake([200, { unreadCount: 2 }], [200, reqs(0)])
    const get = meccgNotifications(cfg, fn, () => t)
    await get()
    t = 30_000
    await get()
    expect(calls).toHaveLength(2)
    t = 61_000
    await get()
    expect(calls).toHaveLength(4)
  })
})
