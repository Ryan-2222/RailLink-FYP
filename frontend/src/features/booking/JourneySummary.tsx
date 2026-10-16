import { durationMinutes, formatDate, formatDuration, hhmm } from '@/lib/format'
import type { Journey } from '@/lib/holds'
import { stationLabel } from '@/lib/stations'
import { ArrowRightIcon, CheckIcon } from '@/components/icons'
import { cx } from '@/components/ui'

export { journeyFrom, segmentFare } from '../../../../shared/src/journey.ts'

const bar = 'rounded-lg border border-l-4 border-slate-200 border-l-brand-700 bg-white px-4 py-3'

/** The trip being booked, as one bar across the top of the booking screens. */
export function JourneySummary({ journey }: { journey: Journey }) {
  if (journey.legs && journey.legs.length > 1) {
    return (
      <div className={bar}>
        <p className="text-sm text-slate-600">
          1 change{journey.interchange ? ` at ${journey.interchange}` : ''} · {formatDate(journey.serviceDate)} ·{' '}
          {formatDuration(durationMinutes(journey.departAt, journey.arriveAt))}
        </p>
        <ol className="mt-2 space-y-2 lg:flex lg:flex-wrap lg:items-end lg:gap-x-10 lg:space-y-0">
          {journey.legs.map((leg, index) => (
            <li key={`${leg.scheduleId}-${leg.origin}`}>
              {index === 1 && journey.waitMinutes != null && (
                <p className="mb-2 text-sm font-medium text-amber-900 lg:mb-1">
                  Change at {stationLabel(journey.interchange)} · wait {journey.waitMinutes} min
                </p>
              )}
              <p className="text-sm text-slate-600">{leg.trainCode}</p>
              <p className="font-semibold text-slate-900">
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
    <div className={cx(bar, 'lg:flex lg:items-center lg:justify-between lg:gap-6')}>
      <p className="flex flex-wrap items-center gap-x-2 text-lg font-semibold text-slate-900">
        <span>
          {hhmm(journey.departAt)} {stationLabel(journey.origin)}
        </span>
        <ArrowRightIcon className="size-5 text-slate-500" />
        <span className="sr-only">to</span>
        <span>
          {hhmm(journey.arriveAt)} {stationLabel(journey.destination)}
        </span>
      </p>
      <p className="text-sm text-slate-600">
        {journey.trainCode} · {formatDate(journey.serviceDate)} ·{' '}
        {formatDuration(durationMinutes(journey.departAt, journey.arriveAt))}
      </p>
    </div>
  )
}

export function Steps({ current }: { current: 1 | 2 | 3 }) {
  const steps = ['Passengers', 'Seats', 'Pay']
  return (
    <ol className="mb-4 flex gap-2 lg:max-w-xl" aria-label="Booking steps">
      {steps.map((label, i) => {
        const n = i + 1
        const state = n < current ? 'done' : n === current ? 'current' : 'todo'
        return (
          <li
            key={label}
            aria-current={state === 'current' ? 'step' : undefined}
            className="flex flex-1 flex-col gap-1.5 text-xs font-medium lg:text-sm"
          >
            <span className={state === 'todo' ? 'h-1.5 rounded-full bg-slate-300' : 'h-1.5 rounded-full bg-brand-700'} />
            <span
              className={cx(
                'flex items-center gap-1',
                state === 'current' ? 'font-semibold text-brand-800' : 'text-slate-600',
              )}
            >
              {state === 'done' && <CheckIcon className="size-4 text-brand-700" />}
              {n}. {label}
              {state === 'done' && <span className="sr-only"> (completed)</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}
