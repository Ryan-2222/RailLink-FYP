import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import type { Station } from '@/lib/api/types'
import { stationLabel } from '@/lib/stations'
import { SwapIcon } from '@/components/icons'
import { cx } from '@/components/ui'

/* Fields shared by the home search and the results workspace. */

function shownName(station: Station | undefined): string {
  return station ? stationLabel(station.name) : ''
}

function stationAliases(station: Station): string[] {
  return [station.name, station.code, stationLabel(station.name), stationLabel(station.code)]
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

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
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

export function PassengerCount({
  value,
  onChange,
  className,
}: {
  value: number
  onChange: (count: number) => void
  className?: string
}) {
  const id = useId()
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">
        Passengers
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className={control}
      >
        {[1, 2, 3, 4, 5].map((count) => (
          <option key={count} value={count}>
            {count}
          </option>
        ))}
      </select>
    </div>
  )
}
