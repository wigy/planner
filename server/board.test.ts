import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { addComment, archiveDone, archivedTickets, boardTickets, checkReadable, createLabel, createSharedBoard, createTicket, listLabels, restoreTicket, sharedBoards, ticketDetail, updateTicket } from './board.ts'
import { type Db, openDb, run } from './db.ts'

let db: Db
const silent = () => {}

beforeEach(() => {
  db = openDb(':memory:')
  run(db, "INSERT INTO users (name, primary_email, created_at) VALUES ('A', 'a@example.com', '2026-01-01'), ('B', 'b@example.com', '2026-01-01')")
})

describe('board', () => {
  it('orders cards by drop position', () => {
    const a = createTicket(db, 1, { title: 'a', col: 'p1' })
    const b = createTicket(db, 1, { title: 'b', col: 'p1' })
    const c = createTicket(db, 1, { title: 'c', col: 'p1' })
    updateTicket(db, 1, c.id, { after: a.id, before: b.id })
    expect(boardTickets(db, 1).map((t) => t.title)).toEqual(['a', 'c', 'b'])
    updateTicket(db, 1, a.id, { col: 'p3' })
    expect(boardTickets(db, 1).filter((t) => t.col === 'p3').map((t) => t.title)).toEqual(['a'])
  })

  it('keeps the other user’s board read-only', () => {
    const t = createTicket(db, 1, { title: 'mine' })
    expect(boardTickets(db, 1)).toHaveLength(1) // anyone can read
    expect(() => updateTicket(db, 2, t.id, { title: 'hijack' })).toThrow(/read-only/)
    expect(() => addComment(db, 2, t.id, 'hi')).toThrow(/read-only/)
  })

  it('archives cards done for 48 hours, and only those', () => {
    const t = createTicket(db, 1, { title: 'x' })
    const u = createTicket(db, 1, { title: 'y' })
    updateTicket(db, 1, t.id, { col: 'done' })
    updateTicket(db, 1, u.id, { col: 'done' })
    updateTicket(db, 1, u.id, { col: 'p1' }) // back out of Done: clock stops
    const later = new Date(Date.now() + 49 * 3600_000)
    expect(archiveDone(db, silent, new Date(Date.now() + 47 * 3600_000))).toBe(0)
    expect(archiveDone(db, silent, later)).toBe(1)
    expect(boardTickets(db, 1).map((x) => x.title)).toEqual(['y'])
    expect(archivedTickets(db, 1, 'x').total).toBe(1)
    restoreTicket(db, 1, t.id)
    expect(boardTickets(db, 1).map((x) => x.title).sort()).toEqual(['x', 'y'])
    expect(ticketDetail(db, 1, t.id).history.map((h) => h.kind)).toEqual(['created', 'moved', 'archived', 'restored'])
  })

  it('stores comments and labels', () => {
    const t = createTicket(db, 1, { title: 'x' })
    const l = createLabel(db, 1, { name: 'Remontti', color: '#000000' })
    const other = createLabel(db, 2, { name: 'Theirs' })
    updateTicket(db, 1, t.id, { labels: [l.id, other.id] })
    addComment(db, 1, t.id, 'first')
    const d = ticketDetail(db, 1, t.id)
    expect(d.labels).toEqual([l.id]) // another user's label is not accepted
    expect(d.commentList.map((c) => c.body)).toEqual(['first'])
  })

  it('marks a ticket blocked and back', () => {
    const t = createTicket(db, 1, { title: 'waiting' })
    expect(t.blocked).toBe(false)
    expect(updateTicket(db, 1, t.id, { blocked: true }).blocked).toBe(true)
    expect(boardTickets(db, 1)[0].blocked).toBe(true)
    expect(() => updateTicket(db, 1, t.id, { blocked: 'yes' })).toThrow(/blocked/)
    expect(updateTicket(db, 1, t.id, { blocked: false }).blocked).toBe(false)
    expect(ticketDetail(db, 1, t.id).history.map((h) => h.kind)).toEqual(['created', 'blocked', 'unblocked'])
  })

  it('adds the reason for blocking as a comment', () => {
    const t = createTicket(db, 1, { title: 'waiting' })
    expect(updateTicket(db, 1, t.id, { blocked: true, reason: ' parts on order ' })).toMatchObject({ blocked: true, blockedBy: null, comments: 1 })
    expect(ticketDetail(db, 1, t.id).commentList.map((c) => c.body)).toEqual(['parts on order'])
  })

  it('blocks on another open ticket until that one is done', () => {
    const a = createTicket(db, 1, { title: 'a' })
    const b = createTicket(db, 1, { title: 'b' })
    expect(updateTicket(db, 1, a.id, { blocked: true, blockedBy: b.id }).blockedBy).toEqual({ id: b.id, title: 'b' })
    updateTicket(db, 1, b.id, { col: 'p1' })
    expect(ticketDetail(db, 1, a.id).blocked).toBe(true)
    updateTicket(db, 1, b.id, { col: 'done' })
    expect(ticketDetail(db, 1, a.id)).toMatchObject({ blocked: false, blockedBy: null })
    expect(ticketDetail(db, 1, a.id).history.at(-1)).toMatchObject({ kind: 'unblocked', payload: { done: 'b' } })
  })

  it('forgets the dependency when unblocked by hand', () => {
    const a = createTicket(db, 1, { title: 'a' })
    const b = createTicket(db, 1, { title: 'b' })
    updateTicket(db, 1, a.id, { blocked: true, blockedBy: b.id })
    expect(updateTicket(db, 1, a.id, { blocked: false }).blockedBy).toBe(null)
  })

  it('refuses a dependency that is not an open ticket of the same board, or that goes in a ring', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((title) => createTicket(db, 1, { title }))
    const done = createTicket(db, 1, { title: 'done', col: 'done' })
    const theirs = createTicket(db, 2, { title: 'theirs' })
    for (const blockedBy of [done.id, theirs.id, 999, 'x']) {
      expect(() => updateTicket(db, 1, a.id, { blocked: true, blockedBy, reason: 'why' })).toThrow(/no such open ticket/)
    }
    expect(() => updateTicket(db, 1, a.id, { blocked: true, blockedBy: a.id })).toThrow(/itself/)
    updateTicket(db, 1, a.id, { blocked: true, blockedBy: b.id })
    updateTicket(db, 1, b.id, { blocked: true, blockedBy: c.id })
    expect(() => updateTicket(db, 1, c.id, { blocked: true, blockedBy: a.id })).toThrow(/already waiting/)
    expect(ticketDetail(db, 1, c.id)).toMatchObject({ blocked: false, comments: 0 })
  })
})

describe('shared boards', () => {
  beforeEach(() => {
    run(db, "INSERT INTO users (name, primary_email, created_at) VALUES ('C', 'c@example.com', '2026-01-01')")
  })

  it('makes one board per combination of users, whoever asks', () => {
    const ab = createSharedBoard(db, 1, [2])
    expect(ab.members.map((m) => m.name)).toEqual(['A', 'B'])
    expect(createSharedBoard(db, 2, [1, 1]).id).toBe(ab.id)
    const abc = createSharedBoard(db, 1, [3, 2])
    expect(abc.id).not.toBe(ab.id)
    expect(sharedBoards(db, 1).map((b) => b.id)).toEqual([ab.id, abc.id])
    expect(sharedBoards(db, 3).map((b) => b.id)).toEqual([abc.id])
  })

  it('needs somebody else, who exists', () => {
    for (const users of [[], [1], [99], ['2'], undefined]) expect(() => createSharedBoard(db, 1, users)).toThrow()
    expect(sharedBoards(db, 1)).toEqual([])
  })

  it('is written by its members and does not exist for others', () => {
    const { id: boardId } = createSharedBoard(db, 1, [2])
    const t = createTicket(db, 1, { title: 'ours', boardId })
    updateTicket(db, 2, t.id, { title: 'ours too', col: 'p1' })
    addComment(db, 2, t.id, 'hi')
    expect(boardTickets(db, { board: boardId })).toMatchObject([{ title: 'ours too', boardId, comments: 1 }])
    expect(boardTickets(db, 1)).toEqual([]) // apart from the author's own board
    expect(() => checkReadable(db, 3, { board: boardId })).toThrow(/no such board/)
    expect(() => ticketDetail(db, 3, t.id)).toThrow(/no such ticket/)
    expect(() => updateTicket(db, 3, t.id, { title: 'x' })).toThrow(/no such ticket/)
    expect(() => addComment(db, 3, t.id, 'x')).toThrow(/no such ticket/)
    expect(() => restoreTicket(db, 3, t.id)).toThrow(/no such ticket/)
    expect(() => createTicket(db, 3, { title: 'x', boardId })).toThrow(/no such board/)
    expect(() => createLabel(db, 3, { name: 'x', boardId })).toThrow(/no such board/)
  })

  it('keeps its labels, blockers and archive apart from the members’ own', () => {
    const { id: boardId } = createSharedBoard(db, 1, [2])
    const mine = createLabel(db, 1, { name: 'Home' })
    const ours = createLabel(db, 1, { name: 'Home', boardId })
    expect(createLabel(db, 2, { name: 'Home', boardId }).id).toBe(ours.id)
    expect(listLabels(db, 1).map((l) => l.id)).toEqual([mine.id])
    expect(listLabels(db, { board: boardId }).map((l) => l.id)).toEqual([ours.id])
    const own = createTicket(db, 1, { title: 'own' })
    const a = createTicket(db, 1, { title: 'a', boardId })
    const b = createTicket(db, 2, { title: 'b', boardId })
    expect(updateTicket(db, 2, a.id, { labels: [mine.id, ours.id] }).labels).toEqual([ours.id])
    expect(() => updateTicket(db, 1, a.id, { blocked: true, blockedBy: own.id })).toThrow(/no such open ticket/)
    expect(updateTicket(db, 1, a.id, { blocked: true, blockedBy: b.id }).blockedBy?.id).toBe(b.id)
    updateTicket(db, 1, b.id, { col: 'done' })
    archiveDone(db, silent, new Date(Date.now() + 49 * 3600_000))
    expect(archivedTickets(db, { board: boardId }, '').tickets.map((t) => t.title)).toEqual(['b'])
    expect(archivedTickets(db, 2, '').total).toBe(0)
  })
})

describe('migration', () => {
  it('keeps the labels of a database from before shared boards', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'planner-')), 'old.db')
    const old = new DatabaseSync(file)
    old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, primary_email TEXT NOT NULL UNIQUE COLLATE NOCASE, created_at TEXT NOT NULL);
      CREATE TABLE labels (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#64748b', UNIQUE (user_id, name));
      CREATE TABLE tickets (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', col TEXT NOT NULL, position REAL NOT NULL,
        done_at TEXT, archived_at TEXT, project_id INTEGER, trello_id TEXT UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE ticket_labels (ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE, label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE, PRIMARY KEY (ticket_id, label_id));
      INSERT INTO users VALUES (1, 'A', 'a@example.com', 't'), (2, 'B', 'b@example.com', 't');
      INSERT INTO labels VALUES (7, 1, 'Home', '#000000');
      INSERT INTO tickets (id, user_id, title, col, position, created_at, updated_at) VALUES (5, 1, 'x', 'p1', 1, 't', 't');
      INSERT INTO ticket_labels VALUES (5, 7);`)
    old.close()
    for (let i = 0; i < 2; i++) {
      const d = openDb(file) // the second time there is nothing left to do
      expect(boardTickets(d, 1)).toMatchObject([{ title: 'x', labels: [7], boardId: null }])
      expect(listLabels(d, 1)).toEqual([{ id: 7, name: 'Home', color: '#000000' }])
      expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      expect(d.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
      const { id: boardId } = createSharedBoard(d, 1, [2])
      createLabel(d, 1, { name: 'Home', boardId })
      d.close()
    }
  })
})
