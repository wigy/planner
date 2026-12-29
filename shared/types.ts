// Types shared by the API and the UI.

export const COLUMNS = ['p1', 'p2', 'p3', 'p4', 'done'] as const
export type Column = (typeof COLUMNS)[number]
export const COLUMN_NAMES: Record<Column, string> = { p1: 'P1', p2: 'P2', p3: 'P3', p4: 'P4', done: 'Done' }

/** Cards in Done for longer than this are archived by the hourly job. */
export const ARCHIVE_AFTER_MS = 48 * 3600_000

export type User = { id: number; name: string; email: string }

/** A board its members all see and edit, and nobody else. There is one per combination of members. */
export type SharedBoard = { id: number; members: User[] }

export type Me = User & {
  accounts: { id: number; email: string; status: string }[]
  others: User[]
  boards: SharedBoard[]
  googleConfigured: boolean
  /** An exercise feed is configured (EXERCISE_FEED_URL), so the Exercises calendar exists. */
  exercisesConfigured: boolean
  /** A news digest is configured (OLLAMA_URL and a feeds file), so Today shows the news. */
  newsConfigured: boolean
  /** Notifications are configured for this user (MECCG_URL), so Today shows them. */
  notificationsConfigured: boolean
}

export type Label = { id: number; name: string; color: string }

export type Ticket = {
  id: number
  /** The board's owner, or on a shared board whoever made the card. */
  userId: number
  /** The shared board it is on; null on a user's own board. */
  boardId: number | null
  title: string
  description: string
  col: Column
  position: number
  doneAt: string | null
  archivedAt: string | null
  projectId: number | null
  /** Waiting on something, so it cannot be worked on now. */
  blocked: boolean
  /** The open card it waits for, if any. Moving that one to Done unblocks this one. */
  blockedBy: { id: number; title: string } | null
  labels: number[]
  comments: number
  createdAt: string
  updatedAt: string
}

export type Comment = { id: number; userId: number; userName: string; body: string; createdAt: string }

export type TicketHistory = { kind: string; userName: string | null; payload: Record<string, unknown>; at: string }

export type TicketDetail = Ticket & { commentList: Comment[]; history: TicketHistory[] }

export type Calendar = {
  id: number
  account: string
  name: string
  color: string
  accessRole: string
  primary: boolean
  selected: boolean
  bookkeeping: boolean
  syncedAt: string | null
}

export type Project = {
  id: number
  title: string
  hashtag: string
  color: string
  rate: number | null
  customer: string
  archived: boolean
}

/** One occurrence of an event, as shown in the views. */
export type Occurrence = {
  id: string // `${eventId}` or `${eventId}@${start}` for an expanded occurrence
  eventId: number
  calendarId: number
  title: string
  description: string
  location: string
  start: string // ISO instant, or YYYY-MM-DD when allDay
  end: string
  allDay: boolean
  recurring: boolean // part of a series (either expanded or an exception)
  editable: boolean
  organizerSelf: boolean
  booking:
    | { kind: 'none' }
    | { kind: 'booked'; projectId: number }
    | { kind: 'conflict'; hashtags: string[] }
  /** On a non-Bookkeeping event: a project hashtag in its title, so it can be sent. */
  taggedProjectId: number | null
  /** On a non-Bookkeeping event: it has already been copied or moved to Bookkeeping. */
  sentTo: number | null
  unknownHashtags: string[]
}

export type ReportEntry = {
  eventId: number
  date: string // YYYY-MM-DD in Europe/Helsinki
  start: string
  end: string
  title: string
  /** The description as plain text, without the project hashtags. */
  text: string
  projectId: number
  minutes: number // exact, clipped to the month
  rounded: number
}

export type Report = {
  month: string
  rounding: string
  projects: { projectId: number; title: string; hashtag: string; rate: number | null; customer: string; minutes: number; entries: ReportEntry[] }[]
  totalMinutes: number
  locked: boolean
  /** Bookkeeping events in the month that book nothing: two project hashtags, or an all-day event without hours. */
  problems: { title: string; start: string; reason: string }[]
}

export type MonthSummary = { month: string; byProject: Record<number, number>; totalMinutes: number }

/**
 * One event of an exercise feed (Rautaloki's GET /api/feed), read-only in planner. All-day:
 * start is the first day and end the day after the last, both YYYY-MM-DD. Timed (a workout
 * done through a timer): both are ISO instants.
 */
export type ExerciseEvent = {
  id: string
  title: string
  allDay: boolean
  start: string
  end: string
  status: 'done' | 'planned'
  kind: string
  description: string
}

/** One story of the news digest: written by the model from the feed items about it. */
export type NewsItem = {
  headline: string
  summary: string
  url: string
  source: string
  /** ISO instant of the newest feed item about the story, if the feeds dated it. */
  published: string | null
  /** How many different outlets carried the story. */
  outlets: number
}

/** Something elsewhere that waits on the user, shown on Today. A url opens in a new window. */
export type Notification = {
  id: string
  level: 'info' | 'warning' | 'error'
  text: string
  url?: string
}

/** The news digest, rebuilt every few hours in the background. */
export type NewsDigest = {
  builtAt: string
  sections: { name: string; items: NewsItem[] }[]
}
