import { describe, expect, it } from 'vitest'
import { parseQuickAdd } from './quickadd.ts'

describe('parseQuickAdd', () => {
  it('takes a start time and assumes an hour', () => {
    expect(parseQuickAdd('12.00 Lunch')).toEqual({ start: 720, end: 780, title: 'Lunch' })
    expect(parseQuickAdd('9:30 Standup #acme')).toEqual({ start: 570, end: 630, title: 'Standup #acme' })
  })
  it('takes a start and an end time', () => {
    expect(parseQuickAdd('12.00-12.30 Call')).toEqual({ start: 720, end: 750, title: 'Call' })
    expect(parseQuickAdd(' 8.15 – 10.00  Review ')).toEqual({ start: 495, end: 600, title: 'Review' })
  })
  it('stops an assumed hour at midnight', () => {
    expect(parseQuickAdd('23.30 Late')).toEqual({ start: 1410, end: 1440, title: 'Late' })
  })
  it('refuses lines without a valid time or a title', () => {
    expect(parseQuickAdd('Lunch')).toBeNull()
    expect(parseQuickAdd('12.00')).toBeNull()
    expect(parseQuickAdd('25.00 Nope')).toBeNull()
    expect(parseQuickAdd('12.75 Nope')).toBeNull()
    expect(parseQuickAdd('13.00-12.00 Backwards')).toBeNull()
    expect(parseQuickAdd('12 Lunch')).toBeNull()
  })
})
