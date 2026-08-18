import { durationMinutes, formatDate, formatDuration, hhmm } from '@/lib/format'
import type { Journey } from '@/lib/holds'
import type { Schedule } from '@/lib/api/types'
import { ArrowRightIcon } from '@/components/icons'

export function journeyFrom(schedule: Schedule, board: number, alight: number): Journey | null {
  const b = schedule.stops.find((s) => s.station_id === board)
  const a = schedule.stops.find((s) => s.station_id === alight)
  if (!b || !a || b.seq >= a.seq) return null
  return {
    scheduleId: schedule.id,
    trainCode: schedule.train_code,
    serviceDate: schedule.service_date,
    boardStationId: board,
    alightStationId: alight,
    origin: b.station_name,
    destination: a.station_name,
    departAt: b.depart_at,
    arriveAt: a.arrive_at,
  }
}

export function segmentFare(schedule: Schedule, board: number, alight: number): number {
  const b = schedule.stops.find((s) => s.station_id === board)
  const a = schedule.stops.find((s) => s.station_id === alight)
  return a && b ? Number(a.fare_from_origin) - Number(b.fare_from_origin) : 0
}

export function JourneySummary({ journey }: { journey: Journey }) {
  return (
    <div className="rounded-2xl bg-brand-800 p-4 text-white">
      <p className="text-sm text-brand-100">
        {journey.trainCode} · {formatDate(journey.serviceDate)} ·{' '}
        {formatDuration(durationMinutes(journey.departAt, journey.arriveAt))}
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-lg font-semibold">
        <span>
          {hhmm(journey.departAt)} {journey.origin}
        </span>
        <ArrowRightIcon className="size-5" />
        <span className="sr-only">to</span>
        <span>
          {hhmm(journey.arriveAt)} {journey.destination}
        </span>
      </p>
    </div>
  )
}

export function Steps({ current }: { current: 1 | 2 | 3 }) {
  const steps = ['Passengers', 'Seats', 'Pay']
  return (
    <ol className="mb-4 flex gap-2" aria-label="Booking steps">
      {steps.map((label, i) => {
        const n = i + 1
        const state = n < current ? 'done' : n === current ? 'current' : 'todo'
        return (
          <li
            key={label}
            aria-current={state === 'current' ? 'step' : undefined}
            className="flex flex-1 flex-col gap-1 text-xs font-medium"
          >
            <span
              className={
                state === 'todo' ? 'h-1.5 rounded-full bg-slate-300' : 'h-1.5 rounded-full bg-brand-700'
              }
            />
            <span className={state === 'current' ? 'text-brand-800' : 'text-slate-600'}>
              {n}. {label}
              {state === 'done' && <span className="sr-only"> (completed)</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
