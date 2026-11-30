/** A quick-add line: `12.00 Text` (an hour from the start) or `12.00-12.30 Text`. */
export type QuickAdd = { start: number; end: number; title: string } // minutes from midnight

const TIME = String.raw`(\d{1,2})[.:](\d{2})`
const LINE = new RegExp(String.raw`^${TIME}(?:\s*[-–]\s*${TIME})?\s+(\S.*)$`)

/** Parses a quick-add line, or null when it does not start with a valid time and carry a title. */
export function parseQuickAdd(text: string): QuickAdd | null {
  const m = LINE.exec(text.trim())
  if (!m) return null
  const start = minutes(m[1], m[2])
  if (start === null || start >= 24 * 60) return null
  let end = start + 60
  if (m[3] !== undefined) {
    const e = minutes(m[3], m[4])
    if (e === null || e <= start) return null
    end = e
  }
  return { start, end: Math.min(end, 24 * 60), title: m[5].trim() }
}

function minutes(h: string, m: string): number | null {
  const hh = Number(h)
  const mm = Number(m)
  if (mm > 59 || hh > 24 || (hh === 24 && mm > 0)) return null
  return hh * 60 + mm
}
