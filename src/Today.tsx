import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react'
import { parseQuickAdd } from '../shared/quickadd.ts'
import { COLUMN_NAMES, type Calendar, type Column, type ExerciseEvent, type Label, type Me, type NewsDigest, type Notification, type Occurrence, type Project, type Ticket } from '../shared/types.ts'
import { api } from './api.ts'
import { Card } from './Board.tsx'
import { EventModal } from './EventModal.tsx'
import { hoursChanged, localDate } from './hours.ts'
import { useKeys } from './keys.ts'
import { type Place, placeApi, placeHref, sharedWith } from './places.ts'
import { TicketModal } from './TicketModal.tsx'
import { withSaved } from './tickets.ts'

/** The columns a card to work on is drawn from, most urgent first. */
const OPEN: Column[] = ['p1', 'p2', 'p3', 'p4']

/** The entry page: what waits elsewhere, one card to work on now from each board, today's and tomorrow's calendar, the training still to do, and the news. */
export function Today({ me }: { me: Me }) {
  const hour = new Date().getHours()
  const greeting = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
  return (
    <div className="page today">
      <h1>
        {greeting}, {me.name.split(' ')[0]}.
      </h1>
      {me.notificationsConfigured && <Notifications />}
      <div className="today-grid">
        {me.exercisesConfigured ? (
          <>
            <div className="today-col">
              <NextCards me={me} />
              <DayCalendar offset={0} />
              <DayCalendar offset={1} />
            </div>
            <Training />
          </>
        ) : (
          <>
            <div className="today-col">
              <NextCards me={me} />
            </div>
            <div className="today-col">
              <DayCalendar offset={0} />
              <DayCalendar offset={1} />
            </div>
          </>
        )}
      </div>
      {me.newsConfigured && <News />}
    </div>
  )
}

/** Things elsewhere that wait on the user, checked every few minutes. Nothing is drawn while there are none. */
function Notifications() {
  const [list, setList] = useState<Notification[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    const load = () =>
      api.get<Notification[]>('/api/notifications').then(
        (l) => {
          setList(l)
          setError('')
        },
        (e) => setError(e.message),
      )
    load()
    const t = setInterval(load, 5 * 60_000)
    return () => clearInterval(t)
  }, [])
  if (list.length === 0 && !error) return null
  return (
    <section className="today-sheet notifications" aria-label="Notifications">
      <ul>
        {list.map((n) => (
          <li key={n.id} className={`notice notice-${n.level}`}>
            {n.url ? (
              <a href={n.url} target="_blank" rel="noopener noreferrer">
                {n.text}
              </a>
            ) : (
              n.text
            )}
          </li>
        ))}
        {error && <li className="notice notice-error">Notifications could not be read: {error}</li>}
      </ul>
    </section>
  )
}

/** How long ago an instant was, roughly: "40 min", "3 h", "2 d". */
function ago(iso: string, now: number): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))
  if (min < 60) return `${min} min ago`
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`
  return `${Math.round(min / 1440)} d ago`
}

/** The news digest, by section: built every few hours on the server by a local model. */
function News() {
  const [digest, setDigest] = useState<NewsDigest | null | undefined>(undefined)
  const [error, setError] = useState('')
  useEffect(() => {
    api.get<NewsDigest | null>('/api/news').then(setDigest, (e) => setError(e.message))
  }, [])
  const now = Date.now()
  return (
    <section className="today-sheet news">
      <header className="today-head">
        <h2>News</h2>
        {digest && <span className="muted small">gathered {ago(digest.builtAt, now)}</span>}
      </header>
      {error && <p className="error">{error}</p>}
      {digest === undefined && !error && <p className="muted">Loading…</p>}
      {digest === null && <p className="empty">The first digest is still being written. It takes a few minutes.</p>}
      {digest && (
        <div className="news-sections">
          {digest.sections.map((s) => (
            <div key={s.name} className="news-section">
              <h3>{s.name}</h3>
              {s.items.length === 0 && <p className="muted small">Nothing from the feeds.</p>}
              <ul>
                {s.items.map((i) => (
                  <li key={i.url}>
                    <a href={i.url} target="_blank" rel="noopener noreferrer" className="news-headline">
                      {i.headline}
                    </a>
                    {i.summary && <p className="news-summary">{i.summary}</p>}
                    <p className="news-meta">
                      {i.source}
                      {i.outlets > 1 && ` and ${i.outlets - 1} more`}
                      {i.published && ` · ${ago(i.published, now)}`}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

/** One box with a card from the user's own board, and one from each shared board that has any to work on. */
function NextCards({ me }: { me: Me }) {
  return (
    <section className="today-sheet next-card">
      <NextCard me={me} place={{ kind: 'user', id: me.id }} />
      {me.boards.map((b) => (
        <NextCard key={b.id} me={me} place={{ kind: 'shared', id: b.id }} sharedWith={sharedWith(me, b)} />
      ))}
    </section>
  )
}

/**
 * A random card, not blocked, from the most urgent column that has any. Drawn once when the page opens,
 * so it stays put while it is worked on; "Another one" draws again from the same column.
 * A shared board shows nothing when it has no card to draw, and leaves the keys to the user's own board.
 */
function NextCard({ me, place, sharedWith }: { me: Me; place: Place; sharedWith?: string }) {
  const base = placeApi(place)
  const shared = place.kind === 'shared'
  const [tickets, setTickets] = useState<Ticket[] | null>(null)
  const [labels, setLabels] = useState<Label[]>([])
  const [pick, setPick] = useState<number | null>(null)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    Promise.all([api.get<Ticket[]>(`${base}/board`), api.get<Label[]>(`${base}/labels`)]).then(
      ([t, l]) => {
        setTickets(t)
        setLabels(l)
      },
      (e) => setError(e.message),
    )
  }, [base])

  // Blocked cards wait on something else, so they are never drawn.
  const workable = useMemo(() => tickets && tickets.filter((t) => !t.blocked), [tickets])
  const col = useMemo(() => workable && OPEN.find((c) => workable.some((t) => t.col === c)), [workable])
  const pool = useMemo(() => (workable && col ? workable.filter((t) => t.col === col) : []), [workable, col])

  const draw = useCallback(() => {
    if (pool.length === 0) return
    setPick((now) => {
      const others = pool.filter((t) => t.id !== now)
      const from = others.length > 0 ? others : pool
      return from[Math.floor(Math.random() * from.length)].id
    })
  }, [pool])
  useEffect(() => {
    if (pick === null) draw()
  }, [pick, draw])

  useKeys((key) => {
    if (shared) return
    if (key === 'a' && pool.length > 1) {
      draw()
      return true
    }
    if (key === 'o' && pick !== null) {
      setOpen(true)
      return true
    }
  })

  const ticket = tickets?.find((t) => t.id === pick)
  const labelById = useMemo(() => new Map(labels.map((l) => [l.id, l])), [labels])
  if (shared && pick === null && !error) return null

  return (
    <div className="next-entry">
      <header className="today-head">
        {shared ? <h3>Shared with {sharedWith}</h3> : <h2>Next up</h2>}
        {col && (
          <span className="muted small">
            one of {pool.length} in <span className={`col-name col-${col}`}>{COLUMN_NAMES[col]}</span>
          </span>
        )}
      </header>
      {error && <p className="error">{error}</p>}
      {tickets === null && !error && <p className="muted">Loading…</p>}
      {tickets !== null && !col && (
        <p className="empty">
          {tickets.some((t) => t.col !== 'done') ? 'Everything open is blocked, waiting on something.' : 'The board is clear. Nothing to do but what you choose.'}
        </p>
      )}
      {ticket && (
        <>
          <button className="focus-card" onClick={() => setOpen(true)} aria-label={`Open ${ticket.title}`}>
            <Card ticket={ticket} labelById={labelById} />
          </button>
          <div className="row">
            {pool.length > 1 && (
              <button className="quiet" onClick={draw}>
                <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2.5 5h8l-2-2M13.5 11h-8l2 2" />
                </svg>
                Another one
              </button>
            )}
            <a className="button quiet" href={placeHref('board', me, place)}>
              The board
            </a>
          </div>
        </>
      )}
      {open && pick !== null && (
        <TicketModal
          id={pick}
          readOnly={false}
          labels={labels}
          onLabelsChange={setLabels}
          onClose={() => setOpen(false)}
          onSaved={(t) => setTickets((ts) => ts && withSaved(ts, t))}
        />
      )}
    </div>
  )
}

const DAY = 86400_000

/** HH.MM of an instant in the browser's zone. */
function clock(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * One day's events from the selected calendars, `offset` days from today, and a line to add one:
 * `12.00 Text` for an hour, or `12.00-12.30 Text`. It goes to the calendar new events last went
 * to, or the primary one.
 */
function DayCalendar({ offset }: { offset: number }) {
  const [events, setEvents] = useState<Occurrence[] | null>(null)
  const [calendars, setCalendars] = useState<Calendar[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [open, setOpen] = useState<Occurrence | null>(null)
  const [line, setLine] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const base = new Date(now)
  const day = localDate(new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset))
  const dayStart = useMemo(() => new Date(`${day}T00:00:00`), [day])
  const dayEnd = useMemo(() => new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate() + 1), [dayStart])

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])

  const load = useCallback(
    () => api.get<Occurrence[]>(`/api/events?start=${dayStart.toISOString()}&end=${dayEnd.toISOString()}`).then(setEvents, (e) => setError(e.message)),
    [dayStart, dayEnd],
  )
  useEffect(() => {
    load()
    api.get<Calendar[]>('/api/calendars').then(setCalendars, () => {})
    api.get<Project[]>('/api/projects').then(setProjects, () => {})
  }, [load])

  const calById = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars])
  const writable = calendars.filter((c) => c.accessRole === 'owner' || c.accessRole === 'writer')
  const remembered = Number(localStorage.getItem('planner.newCalendar'))
  const target = writable.find((c) => c.id === remembered) ?? writable.find((c) => c.primary) ?? writable[0]

  const list = useMemo(
    () =>
      // The server pads all-day events by a day either side, since it does not know the browser's
      // zone, so the neighbouring days' come back too. All-day end dates are exclusive.
      (events ?? [])
        .filter((o) => !o.allDay || (o.start.slice(0, 10) <= day && o.end.slice(0, 10) > day))
        .sort((a, b) => (a.allDay === b.allDay ? Date.parse(a.allDay ? `${a.start}T00:00:00` : a.start) - Date.parse(b.allDay ? `${b.start}T00:00:00` : b.start) : a.allDay ? -1 : 1)),
    [events, day],
  )
  const parsed = parseQuickAdd(line)

  const add = async () => {
    if (!parsed || !target) return
    setBusy(true)
    setError('')
    try {
      const at = (min: number) => new Date(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate(), 0, min).toISOString()
      await api.post('/api/events', { calendarId: target.id, title: parsed.title, start: at(parsed.start), end: at(parsed.end), allDay: false, projectId: null })
      setLine('')
      await load()
      hoursChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="today-sheet day-cal">
      <header className="today-head">
        <h2>{offset === 0 ? 'Calendar' : offset === 1 ? 'Tomorrow' : `In ${offset} days`}</h2>
        <span className="muted small">{dayStart.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
      </header>
      {events === null && !error && <p className="muted">Loading…</p>}
      {events !== null && list.length === 0 && <p className="empty">Nothing in the calendar {offset === 0 ? 'today' : offset === 1 ? 'tomorrow' : 'that day'}.</p>}
      {list.length > 0 && (
        <ul className="day-events">
          {list.map((o) => {
            const start = new Date(o.start)
            const end = new Date(o.end)
            const past = !o.allDay && end.getTime() <= now
            const current = !o.allDay && start.getTime() <= now && end.getTime() > now
            const when = o.allDay ? 'All day' : `${start < dayStart ? '…' : clock(start)}–${end > dayEnd ? '…' : clock(end)}`
            return (
              <li key={o.id}>
                <button className={`day-event ${past ? 'past' : ''} ${current ? 'now' : ''}`} onClick={() => setOpen(o)} style={{ '--cal': calById.get(o.calendarId)?.color ?? '#4285f4' } as CSSProperties}>
                  <span className="day-when">{when}</span>
                  <span className="day-title">{o.title || '(no title)'}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <form
        className="quick-add"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <input value={line} onChange={(e) => setLine(e.target.value)} placeholder="12.00 Lunch  or  12.00-12.30 Call" aria-label={`Add an event ${offset === 0 ? 'today' : offset === 1 ? 'tomorrow' : 'that day'}`} disabled={busy || !target} />
        <button type="submit" disabled={busy || !parsed || !target}>
          Add
        </button>
      </form>
      {line.trim() && !parsed && <p className="muted small">Start with a time: 12.00 Text, or 12.00-12.30 Text.</p>}
      {target && line.trim() && parsed && <p className="muted small">Adds to {target.name}.</p>}
      {error && <p className="error">{error}</p>}
      {open && (
        <EventModal
          occ={open}
          calendar={calById.get(open.calendarId)}
          projects={projects}
          onClose={() => setOpen(null)}
          onChanged={() => {
            setOpen(null)
            load()
            hoursChanged()
          }}
        />
      )}
    </section>
  )
}

/** Monday of the week a date is in, as YYYY-MM-DD. */
function mondayOf(d: Date): string {
  return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7)))
}

/** The first day an event touches, in the browser's zone. */
function firstDay(e: ExerciseEvent): Date {
  return e.allDay ? new Date(`${e.start}T12:00:00`) : new Date(e.start)
}

/**
 * The training from Rautaloki for this week and the next: what is planned and not yet over,
 * and what is already done this week, ticked.
 */
function Training() {
  const [events, setEvents] = useState<ExerciseEvent[] | null>(null)
  const [error, setError] = useState('')
  const now = new Date()
  const today = localDate(now)
  const thisWeek = mondayOf(now)
  const nextWeek = localDate(new Date(Date.parse(`${thisWeek}T12:00:00`) + 7 * DAY))
  const until = localDate(new Date(Date.parse(`${thisWeek}T12:00:00`) + 14 * DAY))

  useEffect(() => {
    api.get<ExerciseEvent[]>(`/api/exercises?from=${thisWeek}&to=${until}`).then(setEvents, (e) => setError(e.message))
  }, [thisWeek, until])

  const weeks = useMemo(() => {
    const shown = (events ?? []).filter((e) => {
      const ends = e.allDay ? e.end > today : Date.parse(e.end) > Date.now()
      return e.status === 'planned' ? ends : mondayOf(firstDay(e)) === thisWeek
    })
    const byWeek = new Map<string, ExerciseEvent[]>()
    for (const e of shown) {
      const week = mondayOf(firstDay(e))
      if (!byWeek.has(week)) byWeek.set(week, [])
      byWeek.get(week)!.push(e)
    }
    // Done first in each week, then what is left, each by day.
    for (const list of byWeek.values()) list.sort((a, b) => (a.status === b.status ? a.start.localeCompare(b.start) : a.status === 'done' ? -1 : 1))
    return [...byWeek].sort(([a], [b]) => a.localeCompare(b))
  }, [events, today, thisWeek])

  const weekName = (w: string) => (w === thisWeek ? 'This week' : w === nextWeek ? 'Next week' : `Week of ${w}`)
  const left = weeks.find(([w]) => w === thisWeek)?.[1].filter((e) => e.status === 'planned').length ?? 0

  return (
    <section className="today-sheet training">
      <header className="today-head">
        <h2>Training</h2>
        {events && <span className="muted small">{left === 0 ? 'nothing left this week' : `${left} still to do this week`}</span>}
      </header>
      {error && <p className="error">{error}</p>}
      {events === null && !error && <p className="muted">Loading…</p>}
      {events !== null && weeks.length === 0 && <p className="empty">Nothing planned in Rautaloki for the next two weeks.</p>}
      {weeks.map(([week, list]) => (
        <div key={week} className="ex-week">
          <h3>{weekName(week)}</h3>
          <ul>
            {list.map((e) => (
              <ExerciseRow key={e.id} e={e} today={today} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}

function ExerciseRow({ e, today }: { e: ExerciseEvent; today: string }) {
  const day = firstDay(e)
  const weekLong = e.allDay && Date.parse(`${e.end}T12:00:00`) - day.getTime() >= 6 * DAY
  const when = weekLong
    ? null
    : localDate(day) === today
      ? 'Today'
      : day.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
  return (
    <li className={`ex-row ex-${e.status} ex-kind-${e.kind}`}>
      <span className="ex-mark" aria-label={e.status === 'done' ? 'done' : 'to do'}>
        {e.status === 'done' && (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 8.5l3.2 3L13 4.5" />
          </svg>
        )}
      </span>
      <span className="ex-text">
        <span className="ex-title">{e.title}</span>
        {e.description && <span className="ex-desc">{e.description}</span>}
      </span>
      {when && <span className={`ex-when ${when === 'Today' ? 'now' : ''}`}>{when}</span>}
    </li>
  )
}
