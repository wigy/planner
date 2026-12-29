import { useEffect, useState } from 'react'
import { COLUMN_NAMES, COLUMNS, type Ticket } from '../shared/types.ts'
import { api } from './api.ts'
import { Modal } from './Modal.tsx'
import { placeApi } from './places.ts'

/** Asks what a card is waiting for: an explanation, another open card, or both. */
export function BlockDialog({ ticket, onBlock, onClose }: {
  ticket: Ticket
  /** Rejects when the card could not be saved; the dialog then stays open and shows why. */
  onBlock: (patch: { reason: string; blockedBy: number | null }) => Promise<void>
  onClose: () => void
}) {
  const [open, setOpen] = useState<Ticket[]>([])
  const [reason, setReason] = useState('')
  const [by, setBy] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const place = ticket.boardId === null ? ({ kind: 'user', id: ticket.userId } as const) : ({ kind: 'shared', id: ticket.boardId } as const)
    api.get<Ticket[]>(`${placeApi(place)}/board`).then(
      (ts) => setOpen(ts.filter((t) => t.id !== ticket.id && t.col !== 'done')),
      (e) => setError(e.message),
    )
  }, [ticket.id, ticket.userId, ticket.boardId])

  return (
    <Modal onClose={onClose}>
      <form
        className="confirm block-form"
        onSubmit={async (e) => {
          e.preventDefault()
          setSaving(true)
          try {
            await onBlock({ reason, blockedBy: by })
          } catch (err) {
            setError((err as Error).message)
            setSaving(false)
          }
        }}
      >
        <h2>What is it waiting for?</h2>
        <label>
          Explanation, added as a comment
          <textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
        </label>
        <label>
          Or another open card; this one is unblocked when that is done
          <select value={by ?? ''} onChange={(e) => setBy(e.target.value ? Number(e.target.value) : null)}>
            <option value="">No card</option>
            {COLUMNS.filter((c) => open.some((t) => t.col === c)).map((c) => (
              <optgroup key={c} label={COLUMN_NAMES[c]}>
                {open
                  .filter((t) => t.col === c)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        {error && <p className="error">{error}</p>}
        <div className="confirm-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving || (!reason.trim() && by === null)}>
            Mark blocked
          </button>
        </div>
      </form>
    </Modal>
  )
}
