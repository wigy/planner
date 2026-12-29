// The todo board: tickets with no time, never written to Google. Each user has
// their own board; the other user's board can be read, never written. A shared
// board is read and written by its members, and does not exist for anyone else.
// That is enforced here rather than only in the UI.

import { ARCHIVE_AFTER_MS, COLUMNS, type Column, type Label, type SharedBoard, type Ticket, type TicketDetail } from '../shared/types.ts'
import { allUsers } from './accounts.ts'
import { all, type Db, get, now, run, tx } from './db.ts'
import { Forbidden, Invalid, NotFound } from './errors.ts'
import type { Notifier } from './notify.ts'

/** Whose cards: a user's own board, by user id, or a shared board. */
export type Place = number | { board: number }

/** The condition that picks a place's rows of `tickets` or `labels`, with its one parameter. */
function within(p: Place): [sql: string, id: number] {
  return typeof p === 'number' ? ['user_id = ? AND board_id IS NULL', p] : ['board_id = ?', p.board]
}

function placeOf(r: { user_id: number; board_id: number | null }): Place {
  return r.board_id === null ? r.user_id : { board: r.board_id }
}

type TicketRow = {
  id: number
  user_id: number
  board_id: number | null
  title: string
  description: string
  col: Column
  position: number
  done_at: string | null
  archived_at: string | null
  project_id: number | null
  blocked: number
  blocked_by: number | null
  blocked_by_title: string | null
  created_at: string
  updated_at: string
  comments: number
  labels: string | null
}

const SELECT = `SELECT t.*, (SELECT count(*) FROM ticket_comments c WHERE c.ticket_id = t.id) AS comments,
  (SELECT b.title FROM tickets b WHERE b.id = t.blocked_by) AS blocked_by_title,
  (SELECT group_concat(label_id) FROM ticket_labels l WHERE l.ticket_id = t.id) AS labels FROM tickets t`

function json(r: TicketRow): Ticket {
  return {
    id: r.id,
    userId: r.user_id,
    boardId: r.board_id,
    title: r.title,
    description: r.description,
    col: r.col,
    position: r.position,
    doneAt: r.done_at,
    archivedAt: r.archived_at,
    projectId: r.project_id,
    blocked: r.blocked === 1,
    blockedBy: r.blocked_by === null ? null : { id: r.blocked_by, title: r.blocked_by_title ?? '' },
    labels: r.labels ? r.labels.split(',').map(Number) : [],
    comments: r.comments,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }
}

function event(db: Db, ticketId: number, userId: number | null, kind: string, payload: Record<string, unknown> = {}, at = now()) {
  run(db, 'INSERT INTO ticket_events (ticket_id, user_id, kind, payload_json, at) VALUES (?,?,?,?,?)', ticketId, userId, kind, JSON.stringify(payload), at)
}

// ---- shared boards -----------------------------------------------------

/** The shared boards a user is a member of. */
export function sharedBoards(db: Db, userId: number): SharedBoard[] {
  const users = new Map(allUsers(db).map((u) => [u.id, u]))
  const rows = all<{ board_id: number; user_id: number }>(
    db,
    'SELECT board_id, user_id FROM board_members WHERE board_id IN (SELECT board_id FROM board_members WHERE user_id = ?) ORDER BY board_id, user_id',
    userId,
  )
  const boards = new Map<number, SharedBoard>()
  for (const r of rows) {
    const b = boards.get(r.board_id) ?? { id: r.board_id, members: [] }
    b.members.push(users.get(r.user_id)!)
    boards.set(r.board_id, b)
  }
  return [...boards.values()]
}

/** The board shared by the user and the others given: the one they already have, or a new one. */
export function createSharedBoard(db: Db, userId: number, others: unknown): SharedBoard {
  if (!Array.isArray(others)) throw new Invalid('users is a list')
  const known = new Set(allUsers(db).map((u) => u.id))
  if (others.some((u) => !known.has(u))) throw new Invalid('no such user')
  const members = [...new Set<number>([userId, ...others])].sort((a, b) => a - b)
  if (members.length < 2) throw new Invalid('pick someone to share the board with')
  const key = members.join()
  const id =
    get<{ id: number }>(db, 'SELECT id FROM boards WHERE member_key = ?', key)?.id ??
    tx(db, () => {
      const id = Number(run(db, 'INSERT INTO boards (member_key, created_at) VALUES (?, ?)', key, now()).lastInsertRowid)
      for (const m of members) run(db, 'INSERT INTO board_members (board_id, user_id) VALUES (?, ?)', id, m)
      return id
    })
  return sharedBoards(db, userId).find((b) => b.id === id)!
}

function isMember(db: Db, boardId: number, userId: number): boolean {
  return !!get(db, 'SELECT 1 FROM board_members WHERE board_id = ? AND user_id = ?', boardId, userId)
}

/** Throws unless the user may read the place: anyone may read a user's own board, only members a shared one. */
export function checkReadable(db: Db, userId: number, place: Place) {
  if (typeof place === 'number') return
  if (!isMember(db, place.board, userId)) throw new NotFound('no such board')
}

/** The place a new card or label goes to: the shared board given, or the user's own. */
function target(db: Db, userId: number, boardId: unknown): Place {
  if (boardId === undefined || boardId === null) return userId
  if (!Number.isInteger(boardId)) throw new Invalid('bad board')
  const place = { board: boardId as number }
  checkReadable(db, userId, place)
  return place
}

// ---- tickets -----------------------------------------------------------

/** Does not check who asks: see checkReadable. */
export function boardTickets(db: Db, place: Place): Ticket[] {
  const [where, id] = within(place)
  return all<TicketRow>(db, `${SELECT} WHERE ${where} AND t.archived_at IS NULL ORDER BY t.col, t.position`, id).map(json)
}

/** Does not check who asks: see checkReadable. */
export function archivedTickets(db: Db, place: Place, q: string, limit = 200, offset = 0): { tickets: Ticket[]; total: number } {
  const like = `%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`
  const [mine, ownerId] = within(place)
  const where = `${mine} AND t.archived_at IS NOT NULL AND (? = '' OR t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\')`
  const total = get<{ n: number }>(db, `SELECT count(*) AS n FROM tickets t WHERE ${where}`, ownerId, q, like, like)!.n
  const tickets = all<TicketRow>(db, `${SELECT} WHERE ${where} ORDER BY t.archived_at DESC LIMIT ? OFFSET ?`, ownerId, q, like, like, limit, offset).map(json)
  return { tickets, total }
}

function row(db: Db, id: number): TicketRow {
  const r = get<TicketRow>(db, `${SELECT} WHERE t.id = ?`, id)
  if (!r) throw new NotFound('no such ticket')
  return r
}

/** A ticket the user may read. One on a shared board of others is not found, rather than forbidden. */
function readable(db: Db, userId: number, id: number): TicketRow {
  const r = row(db, id)
  if (r.board_id !== null && !isMember(db, r.board_id, userId)) throw new NotFound('no such ticket')
  return r
}

function writable(db: Db, userId: number, id: number): TicketRow {
  const r = readable(db, userId, id)
  if (r.board_id === null && r.user_id !== userId) throw new Forbidden("the other user's board is read-only")
  return r
}

export function ticketDetail(db: Db, userId: number, id: number): TicketDetail {
  const r = readable(db, userId, id)
  const commentList = all<{ id: number; user_id: number; name: string; body: string; created_at: string }>(
    db,
    'SELECT c.id, c.user_id, u.name, c.body, c.created_at FROM ticket_comments c JOIN users u ON u.id = c.user_id WHERE c.ticket_id = ? ORDER BY c.created_at, c.id',
    id,
  ).map((c) => ({ id: c.id, userId: c.user_id, userName: c.name, body: c.body, createdAt: c.created_at }))
  const history = all<{ kind: string; name: string | null; payload_json: string; at: string }>(
    db,
    'SELECT e.kind, u.name, e.payload_json, e.at FROM ticket_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.ticket_id = ? ORDER BY e.id',
    id,
  ).map((e) => ({ kind: e.kind, userName: e.name, payload: JSON.parse(e.payload_json), at: e.at }))
  return { ...json(r), commentList, history }
}

function checkCol(c: unknown): Column {
  if (typeof c !== 'string' || !(COLUMNS as readonly string[]).includes(c)) throw new Invalid('bad column')
  return c as Column
}

function endPosition(db: Db, place: Place, col: Column): number {
  const [where, id] = within(place)
  const r = get<{ p: number | null }>(db, `SELECT max(position) AS p FROM tickets WHERE ${where} AND col = ? AND archived_at IS NULL`, id, col)
  return (r?.p ?? 0) + 1024
}

export function createTicket(db: Db, userId: number, input: { title?: unknown; description?: unknown; col?: unknown; boardId?: unknown }): Ticket {
  const place = target(db, userId, input.boardId)
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  if (!title) throw new Invalid('title required')
  const col = input.col === undefined ? 'p2' : checkCol(input.col)
  const t = now()
  const id = tx(db, () => {
    const r = run(db, 'INSERT INTO tickets (user_id, board_id, title, description, col, position, done_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      userId, typeof place === 'number' ? null : place.board, title, typeof input.description === 'string' ? input.description : '', col, endPosition(db, place, col), col === 'done' ? t : null, t, t)
    const id = Number(r.lastInsertRowid)
    event(db, id, userId, 'created', { col })
    return id
  })
  return json(row(db, id))
}

export type TicketPatch = {
  title?: unknown
  description?: unknown
  col?: unknown
  /** Drop position: between these two neighbours (ids), either may be null. */
  after?: unknown
  before?: unknown
  labels?: unknown
  projectId?: unknown
  blocked?: unknown
  /** With `blocked: true`: the id of the open card it waits for, or null. */
  blockedBy?: unknown
  /** With `blocked: true`: why, added as a comment. */
  reason?: unknown
}

/** The card that ticket `id` is to wait for: open, on the same board, and not itself waiting for `id`. */
function blocker(db: Db, place: Place, id: number, value: unknown): TicketRow {
  const [where, placeId] = within(place)
  const by = get<TicketRow>(db, `${SELECT} WHERE t.id = ? AND ${where} AND t.archived_at IS NULL AND t.col <> 'done'`, Number(value), placeId)
  if (!by) throw new Invalid('no such open ticket')
  // Cards waiting for each other in a ring would never be released.
  for (let t: TicketRow | null = by; t; t = t.blocked_by === null ? null : row(db, t.blocked_by)) {
    if (t.id === id) throw new Invalid(by.id === id ? 'a ticket cannot wait for itself' : `"${by.title}" is already waiting for this ticket`)
  }
  return by
}

/** Unblocks the cards that were waiting for ticket `id`, now that it is done. */
function release(db: Db, userId: number, id: number, title: string, t: string) {
  for (const w of all<{ id: number }>(db, 'SELECT id FROM tickets WHERE blocked_by = ?', id)) {
    run(db, 'UPDATE tickets SET blocked = 0, blocked_by = NULL, updated_at = ? WHERE id = ?', t, w.id)
    event(db, w.id, userId, 'unblocked', { done: title })
  }
}

export function updateTicket(db: Db, userId: number, id: number, p: TicketPatch): Ticket {
  const old = writable(db, userId, id)
  if (old.archived_at) throw new Invalid('restore the ticket before changing it')
  const place = placeOf(old)
  const [where, placeId] = within(place)
  tx(db, () => {
    const t = now()
    if (p.title !== undefined) {
      const title = typeof p.title === 'string' ? p.title.trim() : ''
      if (!title) throw new Invalid('title required')
      if (title !== old.title) {
        run(db, 'UPDATE tickets SET title = ? WHERE id = ?', title, id)
        event(db, id, userId, 'title', { from: old.title, to: title })
      }
    }
    if (p.description !== undefined) {
      if (typeof p.description !== 'string') throw new Invalid('bad description')
      if (p.description !== old.description) {
        run(db, 'UPDATE tickets SET description = ? WHERE id = ?', p.description, id)
        event(db, id, userId, 'description')
      }
    }
    if (p.col !== undefined || p.after !== undefined || p.before !== undefined) {
      const col = p.col === undefined ? old.col : checkCol(p.col)
      const neighbour = (v: unknown) => {
        if (v === null || v === undefined) return null
        const n = get<{ position: number }>(db, `SELECT position FROM tickets WHERE id = ? AND ${where} AND col = ? AND archived_at IS NULL`, Number(v), placeId, col)
        return n ? n.position : null
      }
      const a = neighbour(p.after)
      const b = neighbour(p.before)
      let position: number
      if (a !== null && b !== null) position = (a + b) / 2
      else if (a !== null) position = a + 1024
      else if (b !== null) position = b - 1024
      else position = endPosition(db, place, col)
      run(db, 'UPDATE tickets SET col = ?, position = ? WHERE id = ?', col, position, id)
      if (col !== old.col) {
        // Done starts the 48-hour archive clock; leaving Done stops it.
        run(db, 'UPDATE tickets SET done_at = ? WHERE id = ?', col === 'done' ? t : null, id)
        event(db, id, userId, 'moved', { from: old.col, to: col })
        if (col === 'done') release(db, userId, id, old.title, t)
      }
    }
    if (p.labels !== undefined) {
      if (!Array.isArray(p.labels)) throw new Invalid('labels is a list')
      const usable = new Set(all<{ id: number }>(db, `SELECT id FROM labels WHERE ${where}`, placeId).map((l) => l.id))
      const next = [...new Set(p.labels.map(Number))].filter((l) => usable.has(l))
      const prev = old.labels ? old.labels.split(',').map(Number) : []
      run(db, 'DELETE FROM ticket_labels WHERE ticket_id = ?', id)
      for (const l of next) run(db, 'INSERT INTO ticket_labels (ticket_id, label_id) VALUES (?, ?)', id, l)
      if (next.slice().sort().join() !== prev.slice().sort().join()) event(db, id, userId, 'labels', { labels: next })
    }
    if (p.projectId !== undefined) {
      const pid = p.projectId === null ? null : Number(p.projectId)
      if (pid !== null && !get(db, 'SELECT 1 FROM projects WHERE id = ? AND user_id = ?', pid, userId)) throw new Invalid('no such project')
      run(db, 'UPDATE tickets SET project_id = ? WHERE id = ?', pid, id)
    }
    if (p.blocked !== undefined) {
      if (typeof p.blocked !== 'boolean') throw new Invalid('blocked is true or false')
      if (p.reason !== undefined && typeof p.reason !== 'string') throw new Invalid('bad reason')
      let by = p.blocked ? old.blocked_by : null
      let byTitle = old.blocked_by_title
      if (p.blocked && p.blockedBy !== undefined) {
        const b = p.blockedBy === null ? null : blocker(db, place, id, p.blockedBy)
        by = b?.id ?? null
        byTitle = b?.title ?? null
      }
      if (p.blocked !== (old.blocked === 1) || by !== old.blocked_by) {
        run(db, 'UPDATE tickets SET blocked = ?, blocked_by = ? WHERE id = ?', p.blocked ? 1 : 0, by, id)
        event(db, id, userId, p.blocked ? 'blocked' : 'unblocked', by === null ? {} : { by: byTitle })
      }
      if (p.blocked && p.reason?.trim()) insertComment(db, userId, id, p.reason, t)
    }
    run(db, 'UPDATE tickets SET updated_at = ? WHERE id = ?', t, id)
  })
  return json(row(db, id))
}

function insertComment(db: Db, userId: number, id: number, body: string, t: string) {
  run(db, 'INSERT INTO ticket_comments (ticket_id, user_id, body, created_at) VALUES (?,?,?,?)', id, userId, body.trim(), t)
  event(db, id, userId, 'comment')
}

export function addComment(db: Db, userId: number, id: number, body: unknown) {
  writable(db, userId, id)
  if (typeof body !== 'string' || !body.trim()) throw new Invalid('comment is empty')
  const t = now()
  tx(db, () => {
    insertComment(db, userId, id, body, t)
    run(db, 'UPDATE tickets SET updated_at = ? WHERE id = ?', t, id)
  })
}

/** Brings an archived ticket back, to the end of the column given (P2 by default). */
export function restoreTicket(db: Db, userId: number, id: number, col: unknown = 'p2'): Ticket {
  const old = writable(db, userId, id)
  if (!old.archived_at) return json(old)
  const c = checkCol(col)
  tx(db, () => {
    run(db, 'UPDATE tickets SET archived_at = NULL, done_at = ?, col = ?, position = ?, updated_at = ? WHERE id = ?',
      c === 'done' ? now() : null, c, endPosition(db, placeOf(old), c), now(), id)
    event(db, id, userId, 'restored', { to: c })
  })
  return json(row(db, id))
}

/** Archives every card that has been in Done for more than 48 hours. Run hourly. */
export function archiveDone(db: Db, notify: Notifier, at = new Date()): number {
  const cutoff = new Date(at.getTime() - ARCHIVE_AFTER_MS).toISOString()
  const due = all<{ id: number; title: string }>(db, "SELECT id, title FROM tickets WHERE col = 'done' AND archived_at IS NULL AND done_at IS NOT NULL AND done_at <= ?", cutoff)
  if (due.length === 0) return 0
  const t = at.toISOString()
  tx(db, () => {
    for (const d of due) {
      run(db, 'UPDATE tickets SET archived_at = ? WHERE id = ?', t, d.id)
      event(db, d.id, null, 'archived', { reason: 'done for 48 hours' }, t)
    }
  })
  notify('info', `Archived ${due.length} ticket(s) done for over 48 hours: ${due.map((d) => d.title).join('; ')}`, 'Board cleanup')
  return due.length
}

// ---- labels ------------------------------------------------------------

/** Does not check who asks: see checkReadable. */
export function listLabels(db: Db, place: Place): Label[] {
  const [where, id] = within(place)
  return all<Label>(db, `SELECT id, name, color FROM labels WHERE ${where} ORDER BY name COLLATE NOCASE`, id)
}

export function createLabel(db: Db, userId: number, input: { name?: unknown; color?: unknown; boardId?: unknown }): Label {
  const place = target(db, userId, input.boardId)
  const [where, placeId] = within(place)
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) throw new Invalid('name required')
  const color = typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : '#64748b'
  const existing = get<Label>(db, `SELECT id, name, color FROM labels WHERE ${where} AND name = ?`, placeId, name)
  if (existing) return existing
  const r = run(db, 'INSERT INTO labels (user_id, board_id, name, color) VALUES (?,?,?,?)', userId, typeof place === 'number' ? null : place.board, name, color)
  return { id: Number(r.lastInsertRowid), name, color }
}

/** A label the user may change: their own, or one of a shared board they are on. */
function editableLabel(db: Db, userId: number, id: number): Label {
  const l = get<Label & { user_id: number; board_id: number | null }>(db, 'SELECT * FROM labels WHERE id = ?', id)
  const ok = l && (l.board_id === null ? l.user_id === userId : isMember(db, l.board_id, userId))
  if (!ok) throw new NotFound('no such label')
  return l
}

export function updateLabel(db: Db, userId: number, id: number, input: { name?: unknown; color?: unknown }): Label {
  const old = editableLabel(db, userId, id)
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : old.name
  const color = typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : old.color
  run(db, 'UPDATE labels SET name = ?, color = ? WHERE id = ?', name, color, id)
  return { id, name, color }
}

export function deleteLabel(db: Db, userId: number, id: number) {
  editableLabel(db, userId, id)
  run(db, 'DELETE FROM labels WHERE id = ?', id)
}
