import { DndContext, type DragEndEvent, DragOverlay, type DragStartEvent, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { COLUMN_NAMES, COLUMNS, type Column, type Label, type Me, type Ticket } from '../shared/types.ts'
import { api } from './api.ts'
import { useKeys } from './keys.ts'
import { type Place, placeApi, placeHref, sharedWith } from './places.ts'
import { ShareDialog } from './ShareDialog.tsx'
import { TicketModal } from './TicketModal.tsx'
import { withSaved } from './tickets.ts'

/** What an empty column says. */
const COLUMN_EMPTY: Record<Column, string> = {
  p1: 'Nothing urgent.',
  p2: 'Nothing waiting.',
  p3: 'Nothing here yet.',
  p4: 'No plans for some day.',
  done: 'Nothing finished in the last two days.',
}

const DAY = 86400_000

/**
 * How long an urgent card has gone untouched: its title greys a step after a
 * month, three months and half a year, so stale urgent work shows itself.
 */
function staleness(t: Ticket): { level: number; days: number } {
  if (t.col !== 'p1' && t.col !== 'p2') return { level: 0, days: 0 }
  const days = Math.floor((Date.now() - Date.parse(t.updatedAt)) / DAY)
  return { level: days >= 180 ? 3 : days >= 90 ? 2 : days >= 30 ? 1 : 0, days }
}

/** What each column means, in the words of the board it replaced. */
const COLUMN_HINTS: Record<Column, string> = {
  p1: 'Most urgent',
  p2: 'After that',
  p3: 'When there is time',
  p4: 'Some day',
  done: 'Archived after 48 hours',
}

export function Board({ me, place, onBoardsChange }: { me: Me; place: Place; onBoardsChange: () => void }) {
  const shared = place.kind === 'shared'
  const mine = !shared && place.id === me.id
  const readOnly = !shared && !mine
  const base = placeApi(place)
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [labels, setLabels] = useState<Label[]>([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState<number | null>(null)
  const [sharing, setSharing] = useState(false)
  const [filter, setFilter] = useState<number | null>(null)
  const [dragging, setDragging] = useState<Ticket | null>(null)
  // A mouse drags at once; a finger holds a moment first, so a swipe still scrolls the board.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  )

  const load = useCallback(() => {
    Promise.all([api.get<Ticket[]>(`${base}/board`), api.get<Label[]>(`${base}/labels`)])
      .then(([t, l]) => {
        setTickets(t)
        setLabels(l)
        setError('')
      })
      .catch((e) => setError(e.message))
  }, [base])
  useEffect(load, [load])
  // Someone may have shared a board with us since the app was opened.
  useEffect(onBoardsChange, [onBoardsChange])
  useEffect(() => {
    // Keep a board others change fresh when looking at it; ours changes only by us.
    const t = setInterval(load, mine ? 120_000 : 30_000)
    return () => clearInterval(t)
  }, [load, mine])

  const labelById = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels])
  const shown = filter ? tickets.filter((t) => t.labels.includes(filter)) : tickets
  const byCol = (col: Column) => shown.filter((t) => t.col === col).sort((a, b) => a.position - b.position)
  const owner = readOnly ? me.others.find((o) => o.id === place.id) : null
  useKeys((key) => {
    if (key !== 'n' || readOnly) return
    document.getElementById('add-p1')?.focus()
    return true
  })

  function onDragStart(e: DragStartEvent) {
    setDragging(tickets.find((t) => `card:${t.id}` === e.active.id) ?? null)
  }

  async function onDragEnd(e: DragEndEvent) {
    setDragging(null)
    if (!e.over) return
    const id = Number(String(e.active.id).slice(5))
    const overId = String(e.over.id)
    if (overId.startsWith('col:')) return move(id, overId.slice(4) as Column, null)
    const target = tickets.find((t) => t.id === Number(overId.slice(5)))
    if (!target || target.id === id) return
    return move(id, target.col, target.id)
  }

  /** Puts a card in a column, before another card or at the end. */
  async function move(id: number, col: Column, before: number | null) {
    const list = byCol(col).filter((t) => t.id !== id)
    const idx = before === null ? list.length : list.findIndex((t) => t.id === before)
    const after = idx > 0 ? list[idx - 1].id : null
    // Show the move at once; the server's answer then replaces it.
    setTickets((ts) => {
      const moving = ts.find((t) => t.id === id)!
      const pa = after !== null ? ts.find((t) => t.id === after)!.position : null
      const pb = before !== null ? ts.find((t) => t.id === before)!.position : null
      const pos = pa !== null && pb !== null ? (pa + pb) / 2 : pa !== null ? pa + 1024 : pb !== null ? pb - 1024 : 1e12
      return ts.map((t) => (t.id === id ? { ...moving, col, position: pos } : t))
    })
    try {
      const updated = await api.patch<Ticket>(`/api/tickets/${id}`, { col, after, before })
      setTickets((ts) => withSaved(ts, updated))
    } catch (err) {
      setError((err as Error).message)
      load()
    }
  }

  return (
    <div className="board-page">
      <div className="toolbar">
        {me.others.length + me.boards.length > 0 && (
          <div className="segmented" role="group" aria-label="Whose board">
            <a href="#/board" className={mine ? 'on' : ''} aria-current={mine ? 'page' : undefined}>
              My board
            </a>
            {me.boards.map((b) => {
              const on = shared && b.id === place.id
              return (
                <a key={`shared-${b.id}`} href={placeHref('board', me, { kind: 'shared', id: b.id })} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>
                  Shared with {sharedWith(me, b)}
                </a>
              )
            })}
            {me.others.map((o) => (
              <a key={o.id} href={`#/board/${o.id}`} className={o === owner ? 'on' : ''} aria-current={o === owner ? 'page' : undefined}>
                {o.name}
              </a>
            ))}
          </div>
        )}
        <button disabled={me.others.length === 0} title={me.others.length === 0 ? 'Nobody to share with yet: the others must sign in to planner first' : undefined} onClick={() => setSharing(true)}>
          Create Shared Board
        </button>
        <select aria-label="Show cards with label" value={filter ?? ''} onChange={(e) => setFilter(e.target.value ? Number(e.target.value) : null)}>
          <option value="">All labels</option>
          {labels.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <a className="button quiet" href={placeHref('archive', me, place)}>
          Archive
        </a>
        {readOnly && <span className="pill">You can look at {owner?.name ?? 'this'}'s board but not change it</span>}
        {error && <span className="error">{error}</span>}
      </div>
      <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd}>
        <div className="columns">
          {COLUMNS.map((col) => (
            <ColumnView
              key={col}
              col={col}
              tickets={byCol(col)}
              labelById={labelById}
              readOnly={readOnly}
              onOpen={setOpen}
              onMove={move}
              onAdd={async (title) => {
                const t = await api.post<Ticket>('/api/tickets', { title, col, boardId: shared ? place.id : null })
                setTickets((ts) => [...ts, t])
              }}
            />
          ))}
        </div>
        <DragOverlay>{dragging && <Card ticket={dragging} labelById={labelById} overlay />}</DragOverlay>
      </DndContext>
      {sharing && (
        <ShareDialog
          me={me}
          onClose={() => setSharing(false)}
          onDone={(b) => {
            setSharing(false)
            onBoardsChange()
            location.hash = placeHref('board', me, { kind: 'shared', id: b.id })
          }}
        />
      )}
      {open !== null && (
        <TicketModal
          id={open}
          readOnly={readOnly}
          labels={labels}
          onLabelsChange={setLabels}
          onClose={() => setOpen(null)}
          onSaved={(t) => setTickets((ts) => withSaved(ts, t))}
        />
      )}
    </div>
  )
}

function ColumnView(props: {
  col: Column
  tickets: Ticket[]
  labelById: Map<number, Label>
  readOnly: boolean
  onOpen: (id: number) => void
  onMove: (id: number, col: Column, before: number | null) => void
  onAdd: (title: string) => Promise<void>
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${props.col}`, disabled: props.readOnly })
  const [adding, setAdding] = useState('')
  return (
    <section ref={setNodeRef} className={`column col-${props.col} ${isOver ? 'over' : ''}`}>
      <header className="column-head">
        <h2>{COLUMN_NAMES[props.col]}</h2>
        <span className="hint">{COLUMN_HINTS[props.col]}</span>
        <span className="count" aria-label={`${props.tickets.length} cards`}>
          {props.tickets.length}
        </span>
      </header>
      {props.tickets.length === 0 && <p className="column-empty">{COLUMN_EMPTY[props.col]}</p>}
      <div className="cards">
        {props.tickets.map((t) => (
          <DraggableCard key={t.id} ticket={t} labelById={props.labelById} readOnly={props.readOnly} onOpen={props.onOpen} onMove={props.onMove} />
        ))}
      </div>
      {!props.readOnly && (
        <form
          className="add"
          onSubmit={async (e) => {
            e.preventDefault()
            if (!adding.trim()) return
            await props.onAdd(adding.trim())
            setAdding('')
          }}
        >
          <input id={`add-${props.col}`} aria-label={`Add a card to ${COLUMN_NAMES[props.col]}`} placeholder="Add a card" value={adding} onChange={(e) => setAdding(e.target.value)} />
        </form>
      )}
    </section>
  )
}

function DraggableCard(props: {
  ticket: Ticket
  labelById: Map<number, Label>
  readOnly: boolean
  onOpen: (id: number) => void
  onMove: (id: number, col: Column, before: number | null) => void
}) {
  const { ticket, labelById, readOnly, onOpen } = props
  const drag = useDraggable({ id: `card:${ticket.id}`, disabled: readOnly })
  const drop = useDroppable({ id: `card:${ticket.id}`, disabled: readOnly })
  const next = COLUMNS[COLUMNS.indexOf(ticket.col) + 1]
  return (
    <div
      ref={(el) => {
        drag.setNodeRef(el)
        drop.setNodeRef(el)
      }}
      {...drag.attributes}
      {...drag.listeners}
      className={`drop-slot ${drop.isOver && !drag.isDragging ? 'over' : ''} ${drag.isDragging ? 'ghost' : ''}`}
      onClick={() => onOpen(ticket.id)}
    >
      <Card ticket={ticket} labelById={labelById} />
      {!readOnly && next && (
        // On a phone the next column is off screen, so a tap moves the card there instead of a long drag.
        <button
          type="button"
          className="move-next"
          aria-label={`Move to ${COLUMN_NAMES[next]}`}
          title={`Move to ${COLUMN_NAMES[next]}`}
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            props.onMove(ticket.id, next, null)
          }}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 8h8M8.5 4.5L12 8l-3.5 3.5" />
          </svg>
        </button>
      )}
    </div>
  )
}

export function Card({ ticket, labelById, overlay }: { ticket: Ticket; labelById: Map<number, Label>; overlay?: boolean }) {
  return (
    <div
      className={`card card-${ticket.col} stale-${staleness(ticket).level} ${ticket.blocked ? 'blocked' : ''} ${overlay ? 'overlay' : ''}`}
      title={ticket.blocked ? `Blocked: waiting for ${ticket.blockedBy ? `“${ticket.blockedBy.title}”` : 'something'}` : staleness(ticket).level ? `Untouched for ${staleness(ticket).days} days` : undefined}
    >
      {ticket.labels.length > 0 && (
        <div className="labels">
          {ticket.labels.map((l) => {
            const label = labelById.get(l)
            return label ? (
              <span key={l} className="label" style={{ background: label.color }}>
                {label.name}
              </span>
            ) : null
          })}
        </div>
      )}
      <div className="title">
        {ticket.col === 'done' && (
          <svg className="tick" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 8.5l3.2 3L13 4.5" />
          </svg>
        )}
        {ticket.blocked && !ticket.blockedBy && <span className="blocked-mark">Blocked · </span>}
        {ticket.title}
      </div>
      {ticket.blockedBy && <div className="blocked-mark">Blocked by “{ticket.blockedBy.title}”</div>}
      {(ticket.description || ticket.comments > 0) && (
        <div className="meta">
          {ticket.description && (
            <span title="Has a description">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3 4h10M3 8h10M3 12h6" />
              </svg>
            </span>
          )}
          {ticket.comments > 0 && (
            <span title={`${ticket.comments} comments`}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3 3.5h10v7H7l-3 2.5v-2.5H3z" />
              </svg>
              {ticket.comments}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
