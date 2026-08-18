import { useState } from 'react'
import type { Seat } from '@/lib/api/types'
import { usePageTitle } from '@/lib/hooks'
import { Card, PageHeader, SectionTitle } from '@/components/ui'
import { SeatLegend, SeatMap } from './SeatMap'

function make(rows: number[], letters: string, taken: string[], business = false): Seat[] {
  return rows.flatMap((r) =>
    [...letters].map((l) => {
      const seat_no = `${String(r).padStart(2, '0')}${l}`
      return { seat_no, taken: taken.includes(seat_no), seat_class: business ? 'business' : 'standard' } as Seat
    }),
  )
}

const cars: { title: string; note: string; seats: Seat[] }[] = [
  {
    title: '2+2 · what the backend sends today',
    note: 'Seats 01A–04D, four per row.',
    seats: make([1, 2, 3, 4], 'ABCD', ['01B', '02C', '03A']),
  },
  {
    title: '2+3 · second class (CRH / Fuxing)',
    note: 'A and F are windows, C and D sit on the aisle.',
    seats: make([1, 2, 3, 4, 5], 'ABCDF', ['01C', '02D', '02F', '04A', '05B']),
  },
  {
    title: 'Business 2+1 in front of second class 2+3',
    note: 'Rows with a business seat_class are drawn gold and spaced wider.',
    seats: [...make([1, 2], 'ACF', ['02C'], true), ...make([3, 4, 5], 'ABCDF', ['03F', '05A'])],
  },
]

export default function SeatMapPreview() {
  usePageTitle('Seat layout preview')
  return (
    <>
      <PageHeader title="Seat layout preview" subtitle="Developer page. Sample data, nothing is booked." back="/account" />
      <div className="mb-4">
        <SeatLegend />
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {cars.map((car) => (
          <PreviewCar key={car.title} {...car} />
        ))}
      </div>
    </>
  )
}

function PreviewCar({ title, note, seats }: { title: string; note: string; seats: Seat[] }) {
  const [selected, setSelected] = useState<string[]>([])
  return (
    <Card as="section">
      <SectionTitle>{title}</SectionTitle>
      <p className="mb-3 text-sm text-slate-600">{note}</p>
      <SeatMap
        seats={seats}
        selected={selected}
        label={title}
        onToggle={(no) => setSelected((s) => (s.includes(no) ? s.filter((x) => x !== no) : [...s, no]))}
      />
      <p className="mt-2 text-sm text-slate-700" aria-live="polite">
        Selected: {selected.length ? selected.join(', ') : 'none'}
      </p>
    </Card>
  )
}
