import { useState } from 'react'
import type { Me, SharedBoard } from '../shared/types.ts'
import { api } from './api.ts'
import { Modal } from './Modal.tsx'

/** Picks who to share a board with. There is one board per combination, so picking the same people again opens theirs. */
export function ShareDialog({ me, onDone, onClose }: { me: Me; onDone: (board: SharedBoard) => void; onClose: () => void }) {
  const [picked, setPicked] = useState<number[]>(me.others.length === 1 ? [me.others[0].id] : [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const exists = me.boards.some((b) => b.members.length === picked.length + 1 && picked.every((id) => b.members.some((m) => m.id === id)))

  return (
    <Modal onClose={onClose}>
      <form
        className="confirm share-form"
        onSubmit={async (e) => {
          e.preventDefault()
          setSaving(true)
          try {
            onDone(await api.post<SharedBoard>('/api/boards', { users: picked }))
          } catch (err) {
            setError((err as Error).message)
            setSaving(false)
          }
        }}
      >
        <h2>Create a shared board</h2>
        {me.others.length === 0 ? (
          <p>There is nobody to share with yet. People appear here once they have signed in to planner.</p>
        ) : (
          <fieldset>
            <legend>Everyone you pick can see and change the cards on it.</legend>
            {me.others.map((o) => (
              <label key={o.id}>
                <input type="checkbox" checked={picked.includes(o.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, o.id] : picked.filter((id) => id !== o.id))} /> {o.name}{' '}
                <span className="muted small">{o.email}</span>
              </label>
            ))}
          </fieldset>
        )}
        {exists && <p className="muted">You already have this shared board.</p>}
        {error && <p className="error">{error}</p>}
        <div className="confirm-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={saving || picked.length === 0}>
            {exists ? 'Open board' : 'Create board'}
          </button>
        </div>
      </form>
    </Modal>
  )
}
