import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Station } from '@/lib/api/types'
import { stationLabel, stationSearchTerms } from '@/lib/stations'
import { SwapIcon } from '@/components/icons'
import { cx } from '@/components/ui'

/* Fields shared by the home search and the results workspace. */

function shownName(station: Station | undefined): string {
  return station ? stationLabel(station.name) : ''
}

function stationAliases(station: Station): string[] {
  return stationSearchTerms(station)
}

function stationMatches(station: Station, query: string): boolean {
  return stationAliases(station).some((part) => part.toLowerCase().includes(query))
}

function stationExact(station: Station, typed: string): boolean {
  const needle = typed.trim().toLowerCase()
  if (!needle) return false
  return stationAliases(station).some((part) => part.toLowerCase() === needle)
}

export function stationName(stations: Station[], code: string) {
  const found = stations.find((s) => s.code === code || s.name === code)
  return stationLabel(found?.name ?? code)
}

const control =
  'tap block w-full rounded-lg border border-slate-500 bg-white px-3 py-2.5 text-lg font-semibold text-slate-900'

export function StationSelect({
  label,
  value,
  stations,
  onChange,
  className,
}: {
  label: string
  value: string
  stations: Station[]
  onChange: (code: string) => void
  className?: string
}) {
  const id = useId()
  const listId = useId()
  const selected = stations.find((s) => s.code === value)
  const [text, setText] = useState(() => shownName(selected))
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const focused = useRef(false)

  useEffect(() => {
    if (focused.current) return
    setText(shownName(selected))
  }, [selected])

  const query = text.trim().toLowerCase()
  const matches = stations.filter((station) => !query || stationMatches(station, query))

  const choose = (station: Station) => {
    onChange(station.code)
    setText(shownName(station))
    setOpen(false)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setOpen(true)
      setActive((index) => Math.min(index + 1, Math.max(matches.length - 1, 0)))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((index) => Math.max(index - 1, 0))
    } else if (event.key === 'Enter' && open && matches[active]) {
      event.preventDefault()
      choose(matches[active])
    } else if (event.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div className={cx('relative', className)}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">
        {label}
      </label>
      <input
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        value={text}
        onFocus={() => {
          focused.current = true
          setOpen(true)
        }}
        onBlur={() => {
          focused.current = false
          const exact = stations.find((station) => stationExact(station, text))
          if (exact && exact.code !== value) choose(exact)
          else setText(shownName(exact ?? selected))
          setOpen(false)
        }}
        onChange={(event) => {
          setText(event.target.value)
          setOpen(true)
          setActive(0)
        }}
        onKeyDown={onKeyDown}
        className={cx(control, 'pr-16 lg:pr-3')}
      />
      {open && (
        // Floats over the form, so opening the list does not push the page down.
        <ul
          id={listId}
          role="listbox"
          className="absolute inset-x-0 top-full z-20 mt-1 max-h-60 overflow-auto rounded-lg bg-white py-1 shadow-lg ring-1 ring-slate-300"
        >
          {matches.length === 0 ? (
            <li className="px-3 py-2 text-sm text-slate-600">No station matches</li>
          ) : (
            matches.map((station, index) => (
              <li key={station.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(station)}
                  className={cx('block w-full px-3 py-2 text-left hover:bg-brand-50', index === active && 'bg-brand-50')}
                >
                  {shownName(station)} ({station.code})
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  )
}

/**
 * From, swap, To. Stacked on a phone with the swap button over the right
 * edge; side by side on a desktop with the swap button between them.
 */
export function StationPair({
  stations,
  origin,
  destination,
  onChange,
  className,
}: {
  stations: Station[]
  origin: string
  destination: string
  onChange: (next: { origin: string; destination: string }) => void
  className?: string
}) {
  return (
    <div className={cx('relative grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-end', className)}>
      <StationSelect
        label="From"
        value={origin}
        stations={stations}
        onChange={(code) => onChange({ origin: code, destination })}
      />
      <button
        type="button"
        onClick={() => onChange({ origin: destination, destination: origin })}
        className="tap absolute top-1/2 right-3 z-10 inline-flex -translate-y-1/4 items-center justify-center rounded-full bg-white text-brand-800 shadow ring-1 ring-slate-400 hover:bg-brand-50 lg:static lg:mb-0.5 lg:translate-y-0 lg:rotate-90 lg:shadow-none"
      >
        <SwapIcon />
        <span className="sr-only">Swap departure and arrival stations</span>
      </button>
      <StationSelect
        label="To"
        value={destination}
        stations={stations}
        onChange={(code) => onChange({ origin, destination: code })}
      />
    </div>
  )
}

/** The stepper can show 0. A search or a booking still needs 1 to 9. */
export const PARTY_MAX = 9
export const ZERO_PASSENGER_MESSAGE = 'Choose at least 1 passenger.'

export function searchParty(count: number): number | null {
  if (!Number.isInteger(count) || count < 1 || count > PARTY_MAX) return null
  return count
}

function passengerSummary(count: number): string {
  return count === 1 ? '1 passenger' : `${count} passengers`
}

/**
 * A compact box. Clicking it opens the +/− stepper. The form still has to
 * refuse 0 before it searches.
 */
export function PassengerCount({
  value,
  onChange,
  invalid = false,
  className,
}: {
  value: number
  onChange: (count: number) => void
  invalid?: boolean
  className?: string
}) {
  const popupId = useId()
  const root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const setCount = (next: number) => {
    onChange(Math.min(PARTY_MAX, Math.max(0, next)))
  }

  return (
    <div ref={root} className={cx('relative', className)}>
      <div className="mb-1 text-sm font-medium text-slate-700">Passengers</div>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popupId}
        aria-invalid={invalid || undefined}
        aria-label={`Passengers, ${passengerSummary(value)}`}
        onClick={() => setOpen((current) => !current)}
        className={cx(
          'tap flex w-full items-center justify-between gap-2 rounded-lg border bg-white px-3 py-2.5 text-left text-lg font-semibold text-slate-900',
          invalid ? 'border-red-600' : 'border-slate-500',
        )}
      >
        <span className="tabular-nums">{value}</span>
        <span aria-hidden="true" className="text-sm text-slate-600">
          ▾
        </span>
      </button>
      {open && (
        <div
          id={popupId}
          role="dialog"
          aria-label="Passengers"
          className="absolute top-full right-0 z-30 mt-1 flex min-w-64 items-center justify-between gap-3 rounded-lg bg-white px-3 py-2 shadow-lg ring-1 ring-slate-300"
        >
          <span className="text-sm font-medium text-slate-800">Passengers</span>
          <span className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Fewer passengers"
              disabled={value <= 0}
              onClick={() => setCount(value - 1)}
              className="inline-flex size-11 items-center justify-center rounded-lg border border-slate-500 text-xl leading-none font-semibold text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-400"
            >
              −
            </button>
            <span
              role="status"
              aria-label="Passenger count"
              aria-live="polite"
              className="w-8 text-center text-lg font-semibold tabular-nums"
            >
              {value}
            </span>
            <button
              type="button"
              aria-label="More passengers"
              disabled={value >= PARTY_MAX}
              onClick={() => setCount(value + 1)}
              className="inline-flex size-11 items-center justify-center rounded-lg border border-slate-500 text-xl leading-none font-semibold text-slate-900 hover:bg-slate-50 disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-400"
            >
              +
            </button>
          </span>
        </div>
      )}
    </div>
  )
}
