import type { Me, SharedBoard, User } from '../shared/types.ts'

/** Whose board a page shows: a user's own, or a shared one. */
export type Place = { kind: 'user' | 'shared'; id: number }

/** From the address: #/board, #/board/<user id> or #/board/shared/<board id>. */
export function parsePlace(me: Me, args: string[]): Place {
  if (args[0] === 'shared') return { kind: 'shared', id: Number(args[1]) }
  return { kind: 'user', id: args[0] ? Number(args[0]) : me.id }
}

export function placeHref(page: 'board' | 'archive', me: Me, place: Place): string {
  if (place.kind === 'shared') return `#/${page}/shared/${place.id}`
  return place.id === me.id ? `#/${page}` : `#/${page}/${place.id}`
}

export function placeApi(place: Place): string {
  return `/api/${place.kind === 'shared' ? 'boards' : 'users'}/${place.id}`
}

/** The other members' names: "A", "A and B", "A, B and C". */
export function sharedWith(me: User, board: SharedBoard): string {
  return new Intl.ListFormat('en-GB').format(board.members.filter((m) => m.id !== me.id).map((m) => m.name))
}
