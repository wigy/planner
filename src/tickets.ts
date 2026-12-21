import type { Ticket } from '../shared/types.ts'

/** The board with a saved card in place, and the cards that waited for it unblocked if it is done, as the server does. */
export function withSaved(tickets: Ticket[], saved: Ticket): Ticket[] {
  return tickets.map((t) => {
    if (t.id === saved.id) return saved
    if (t.blockedBy?.id !== saved.id) return t
    return saved.col === 'done' ? { ...t, blocked: false, blockedBy: null } : { ...t, blockedBy: { id: saved.id, title: saved.title } }
  })
}
