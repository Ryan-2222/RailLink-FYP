import type { LayoutSeat, SeatLayout } from './seatLayout'

/* Geometry in viewBox units. The SVG scales to its container width, so one
 * drawing fits a 320 px phone and a desktop column alike. A seat is drawn
 * 40 units wide; on a 360 px phone that is about 46 CSS px, above the
 * 44 px touch target size. */
export const CELL = 46
export const SEAT = 40
export const AISLE = 30
export const WALL = 8
export const INSET = 8
export const PAD = 14
export const FRONT = 30
export const VESTIBULE = 58
export const ROW_H = 50
export const SECTION_H = 26

export interface PlacedSeat {
  seat: LayoutSeat
  x: number
  y: number
  rowIndex: number
}

export interface SeatSection {
  y: number
  label: string
  business: boolean
}

export interface SeatGeometry {
  width: number
  height: number
  bodyW: number
  placed: PlacedSeat[]
  sections: SeatSection[]
  rowLabels: { y: number; x: number; row: number }[]
  windows: number[]
  contentX: number
  innerW: number
}

export function placeSeats(layout: SeatLayout): SeatGeometry {
  const innerW = layout.columns.reduce((width, column) => width + (column === null ? AISLE : CELL), 0)
  const bodyW = innerW + 2 * (WALL + INSET)
  const width = bodyW + 2 * PAD
  const contentX = PAD + WALL + INSET

  const placed: PlacedSeat[] = []
  const sections: SeatSection[] = []
  const rowLabels: SeatGeometry['rowLabels'] = []
  const windows: number[] = []
  const showSections = new Set(layout.rows.map((row) => row.seatClass)).size > 1

  let y = FRONT + VESTIBULE
  let previousClass: string | null = null
  layout.rows.forEach((row, rowIndex) => {
    if (showSections && row.seatClass !== previousClass) {
      sections.push({
        y,
        label: row.seatClass === 'business' ? 'Business class' : 'Standard class',
        business: row.seatClass === 'business',
      })
      y += SECTION_H
    }
    previousClass = row.seatClass

    const seatCount = row.columns.filter(Boolean).length
    const aisles = row.columns.length - seatCount
    const cellW = (innerW - aisles * AISLE) / seatCount
    let x = contentX
    row.columns.forEach((column, index) => {
      if (column === null) {
        rowLabels.push({ y: y + SEAT / 2, x: x + AISLE / 2, row: row.row })
        x += AISLE
        return
      }
      const seat = row.cells[index]
      if (seat) placed.push({ seat, x: x + (cellW - SEAT) / 2, y, rowIndex })
      x += cellW
    })
    windows.push(y + 6)
    y += ROW_H
  })

  const height = y + VESTIBULE - (ROW_H - SEAT) + 8
  return { width, height, bodyW, placed, sections, rowLabels, windows, contentX, innerW }
}
