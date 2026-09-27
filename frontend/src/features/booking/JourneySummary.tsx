import { durationMinutes, formatDate, formatDuration, hhmm } from '@/lib/format'
import type { Journey } from '@/lib/holds'
import { stationLabel } from '@/lib/stations'
import { ArrowRightIcon } from '@/components/icons'

export { journeyFrom, segmentFare } from '../../../../shared/src/journey.ts'

export function JourneySummary({ journey }: { journey: Journey }) {
  if (journey.legs && journey.legs.length > 1) {
    return (
      <div className="rounded-2xl bg-brand-800 p-4 text-white">
        <p className="text-sm text-brand-100">
          1 change{journey.interchange ? ` at ${journey.interchange}` : ''} · {formatDate(journey.serviceDate)} ·{' '}
          {formatDuration(durationMinutes(journey.departAt, journey.arriveAt))}
        </p>
        <ol className="mt-2 space-y-2">
          {journey.legs.map((leg, index) => (
            <li key={`${leg.scheduleId}-${leg.origin}`}>
              {index === 1 && journey.waitMinutes != null && (
                <p className="mb-2 text-sm text-amber-100">
                  Change at {stationLabel(journey.interchange)} · wait {journey.waitMinutes} min
                </p>
              )}
              <p className="text-sm text-brand-100">{leg.trainCode}</p>
              <p className="font-semibold">
                {hhmm(leg.departAt)} {stationLabel(leg.origin)}
                <span className="sr-only"> to </span>
                <span aria-hidden="true"> → </span>
                {hhmm(leg.arriveAt)} {stationLabel(leg.destination)}
              </p>
            </li>
          ))}
        </ol>
      </div>
    )
  }
  return (
    <div className="rounded-2xl bg-brand-800 p-4 text-white">
      <p className="text-sm text-brand-100">
        {journey.trainCode} · {formatDate(journey.serviceDate)} ·{' '}
        {formatDuration(durationMinutes(journey.departAt, journey.arriveAt))}
      </p>
      <p className="mt-1 flex flex-wrap items-center gap-x-2 text-lg font-semibold">
        <span>
          {hhmm(journey.departAt)} {stationLabel(journey.origin)}
        </span>
        <ArrowRightIcon className="size-5" />
        <span className="sr-only">to</span>
        <span>
          {hhmm(journey.arriveAt)} {stationLabel(journey.destination)}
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
