import type { Seat, SeatClass } from './types'

/**
 * Turns the backend's flat seat list ("01A", "01B", ...) into rows and
 * columns. A `null` column is the aisle.
 *
 *   2+2  A B | C D      what the backend generates today (4 seats a row)
 *   2+3  A B C | D F    CRH / Fuxing second class
 *   2+1  A C | F        business class
 */
export type Column = string | null

export interface LayoutSeat extends Seat {
  row: number
  letter: string
  seatClass: SeatClass
  position: 'window' | 'aisle' | 'middle'
}

export interface LayoutRow {
  row: number
  seatClass: SeatClass
  columns: Column[]
  cells: (LayoutSeat | null)[]
}

export interface SeatLayout {
  name: string
  /** The widest row's columns; it sets the width of the car. */
  columns: Column[]
  rows: LayoutRow[]
}

// Smallest first: the first preset that contains every letter wins.
const PRESETS: { name: string; columns: Column[] }[] = [
  { name: '2+1', columns: ['A', 'C', null, 'F'] },
  { name: '2+2', columns: ['A', 'B', null, 'C', 'D'] },
  { name: '2+3', columns: ['A', 'B', 'C', null, 'D', 'F'] },
]

function parse(label: string) {
  const match = /^(\d+)([A-Z])$/.exec(label)
  return match ? { row: Number(match[1]), letter: match[2] } : null
}

function pickColumns(letters: Set<string>): { name: string; columns: Column[] } {
  for (const preset of PRESETS) {
    const known = preset.columns.filter(Boolean) as string[]
    if ([...letters].every((letter) => known.includes(letter))) return preset
  }
  const sorted = [...letters].sort()
  const half = Math.ceil(sorted.length / 2)
  return { name: 'custom', columns: [...sorted.slice(0, half), null, ...sorted.slice(half)] }
}

function positionOf(columns: Column[], index: number): LayoutSeat['position'] {
  if (index === 0 || index === columns.length - 1) return 'window'
  if (columns[index - 1] === null || columns[index + 1] === null) return 'aisle'
  return 'middle'
}

export function buildLayout(seats: Seat[]): SeatLayout {
  const parsed = seats.flatMap((seat) => {
    const parts = parse(seat.seat_no)
    return parts ? [{ seat, ...parts }] : []
  })
  const byRowClass = new Map<number, SeatClass>()
  for (const { row, seat } of parsed) {
    if (seat.seat_class === 'business') byRowClass.set(row, 'business')
  }

  // Business rows use their own (wider) layout, so pick columns per class.
  const lettersFor = (cls: SeatClass) =>
    new Set(parsed.filter((item) => (byRowClass.get(item.row) ?? 'standard') === cls).map((item) => item.letter))
  const standard = pickColumns(lettersFor('standard'))
  const business = byRowClass.size ? pickColumns(lettersFor('business')) : standard
  const widest = business.columns.length > standard.columns.length ? business : standard

  const rows = new Map<number, LayoutRow>()
  for (const { seat, row, letter } of parsed) {
    const seatClass = byRowClass.get(row) ?? 'standard'
    const preset = seatClass === 'business' ? business : standard
    if (!rows.has(row)) rows.set(row, { row, seatClass, columns: preset.columns, cells: preset.columns.map(() => null) })
    const index = preset.columns.indexOf(letter)
    if (index < 0) continue
    rows.get(row)!.cells[index] = {
      ...seat,
      row,
      letter,
      seatClass,
      position: positionOf(preset.columns, index),
    }
  }

  return {
    name: business === standard ? standard.name : `${business.name} / ${standard.name}`,
    columns: widest.columns,
    rows: [...rows.values()].sort((a, b) => a.row - b.row),
  }
}

export function describeSeat(seat: LayoutSeat, selected: boolean): string {
  const parts = [`Seat ${seat.seat_no}`, seat.position === 'middle' ? 'middle seat' : `${seat.position} seat`]
  if (seat.seatClass === 'business') parts.push('business class')
  parts.push(seat.taken ? 'sold' : selected ? 'selected' : 'available')
  return parts.join(', ')
}
