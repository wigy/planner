// Notifications on Today: things elsewhere that wait on the user. For now, the ai-meccg game server.
//
// Read with its master key, server to server:
//   GET <MECCG_URL>/api/system/mail/admin/unread   200 {unreadCount}
//   GET <MECCG_URL>/api/system/ai-requests         200 {requests: [...]}, the unhandled ones
// Answers are cached for a minute. A source that cannot be read becomes a notification of its own.

import type { Notification } from '../shared/types.ts'

export type MeccgConfig = { url: string; key: string }

/** More unhandled requests than this make a notification. */
export const REQUESTS_LIMIT = 10

const TTL_MS = 60_000

/** A function giving the notifications from ai-meccg. */
export function meccgNotifications(cfg: MeccgConfig, fetchFn: typeof fetch = fetch, now = () => Date.now()) {
  const base = cfg.url.replace(/\/+$/, '')
  let cache: { at: number; list: Notification[] } | null = null

  const get = async (path: string): Promise<Record<string, unknown>> => {
    const res = await fetchFn(`${base}${path}`, { headers: { authorization: `Bearer ${cfg.key}` }, signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object') throw new Error('unexpected answer')
    return body
  }

  return async (): Promise<Notification[]> => {
    if (cache && now() - cache.at < TTL_MS) return cache.list
    const list: Notification[] = []
    const [mail, requests] = await Promise.allSettled([get('/api/system/mail/admin/unread'), get('/api/system/ai-requests')])

    if (mail.status === 'rejected') list.push({ id: 'meccg-mail', level: 'error', text: `ai-meccg admin mail could not be read: ${(mail.reason as Error).message}` })
    else {
      const n = mail.value.unreadCount
      if (typeof n !== 'number') list.push({ id: 'meccg-mail', level: 'error', text: 'ai-meccg admin mail: unexpected answer' })
      else if (n > 0) list.push({ id: 'meccg-mail', level: 'info', text: `${n} unread ${n === 1 ? 'message' : 'messages'} in the ai-meccg admin box`, url: base })
    }

    if (requests.status === 'rejected') list.push({ id: 'meccg-requests', level: 'error', text: `ai-meccg requests could not be read: ${(requests.reason as Error).message}` })
    else {
      const r = requests.value.requests
      if (!Array.isArray(r)) list.push({ id: 'meccg-requests', level: 'error', text: 'ai-meccg requests: unexpected answer' })
      else if (r.length > REQUESTS_LIMIT) list.push({ id: 'meccg-requests', level: 'warning', text: `${r.length} unhandled requests in ai-meccg`, url: base })
    }

    cache = { at: now(), list }
    return list
  }
}
