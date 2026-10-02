import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import type { Station } from '@/lib/api/types'
import { useSession } from '@/lib/auth'
import { addDays, formatDate, hhmm, todayIso } from '@/lib/format'
import { stationLabel } from '@/lib/stations'
import { usePageTitle } from '@/lib/hooks'
import {
  useAddRecentSearch,
  useClearRecentSearches,
  useFavourites,
  useRecentSearches,
  useSaveStationPrefs,
  useStationPrefs,
  useStations,
  useWallet,
} from '@/lib/queries'
import { ArrowRightIcon, StarIcon, SwapIcon, TicketIcon } from '@/components/icons'
import { Alert, Button, Card, cx, SectionTitle, Skeleton } from '@/components/ui'

const DAYS_AHEAD = 7

export function HomePage() {
  usePageTitle('Search trains')
  const navigate = useNavigate()
  const session = useSession()
  const stations = useStations()
  const prefs = useStationPrefs()
  const savePrefs = useSaveStationPrefs()
  const addRecent = useAddRecentSearch()
  const [date, setDate] = useState(todayIso())
  const [passengers, setPassengers] = useState(1)
  const [error, setError] = useState<string | null>(null)

  const list = stations.data ?? []
  const pick = (code: string, index: number) => list.find((s) => s.code === code)?.code ?? list.at(index)?.code ?? ''
  const fallback = { origin: pick('HKW', 0), destination: pick('GZS', -1) }
  // The form reads straight from the query cache, so a swap is one cache
  // write (optimistic) and a failed save rolls the form back with it.
  const { origin, destination } = prefs.data ?? fallback

  const setStations = (next: { origin: string; destination: string }) => {
    setError(null)
    // Clearing a combobox is not a station. An empty code is rejected by
    // PUT /me/preferences and the optimistic save would roll back with a toast.
    if (!next.origin.trim() || !next.destination.trim()) return
    savePrefs.mutate(next)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!origin || !destination) return setError('Choose where you are leaving from and going to.')
    if (origin === destination) return setError('The two stations must be different.')
    addRecent.mutate({ origin, destination, date, at: Date.now() })
    navigate(
      `/results?${new URLSearchParams({ from: origin, to: destination, date, passengers: String(passengers) })}`,
    )
  }

  return (
    <>
      <h1 id="page-title" tabIndex={-1} className="sr-only">
        Search trains
      </h1>
      <div className="-mx-4 -mt-4 mb-4 bg-brand-800 px-4 pt-4 pb-16 text-white md:rounded-b-3xl">
        <p className="text-2xl font-bold">Where to today?</p>
        <p className="text-brand-100">High-speed rail across the Greater Bay Area</p>
      </div>

      <Card className="-mt-14 mb-6">
        <form onSubmit={submit} noValidate aria-label="Search trains" className="space-y-4">
          {stations.isPending ? (
            <div role="status" className="space-y-3">
              <span className="sr-only">Loading stations</span>
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
            </div>
          ) : stations.isError && list.length === 0 ? (
            <Alert kind="error" title="Stations could not be loaded">
              Connect to the internet once so the station list can be saved on this device.
            </Alert>
          ) : (
            <div className="relative grid gap-3">
              <StationSelect
                label="From"
                value={origin}
                stations={list}
                onChange={(code) => setStations({ origin: code, destination })}
              />
              <StationSelect
                label="To"
                value={destination}
                stations={list}
                onChange={(code) => setStations({ origin, destination: code })}
              />
              <button
                type="button"
                onClick={() => setStations({ origin: destination, destination: origin })}
                className="tap absolute top-1/2 right-3 z-10 inline-flex -translate-y-1/4 items-center justify-center rounded-full bg-white text-brand-800 shadow ring-1 ring-slate-400 hover:bg-brand-50"
              >
                <SwapIcon />
                <span className="sr-only">Swap departure and arrival stations</span>
              </button>
            </div>
          )}

          <DatePicker value={date} onChange={setDate} />
          <PassengerCount value={passengers} onChange={setPassengers} />

          {error && <Alert kind="error">{error}</Alert>}
          <Button type="submit" block disabled={list.length === 0}>
            Search trains
          </Button>
        </form>
      </Card>

      <NextTrip />
      {session && (
        <>
          <Favourites date={date} passengers={passengers} stations={list} />
          <RecentSearches passengers={passengers} stations={list} />
        </>
      )}
      {!session && <SignInHint />}
    </>
  )
}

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

function StationSelect({
  label,
  value,
  stations,
  onChange,
}: {
  label: string
  value: string
  stations: Station[]
  onChange: (code: string) => void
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
    <div>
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
        className="tap block w-full rounded-xl border border-slate-500 bg-white py-3 pr-16 pl-3 text-lg font-semibold text-slate-900"
      />
      {open && (
        <ul id={listId} role="listbox" className="mt-1 max-h-60 overflow-auto rounded-xl bg-white py-1 shadow-lg ring-1 ring-slate-300">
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
                  className={cx(
                    'block w-full px-3 py-2 text-left hover:bg-brand-50',
                    index === active && 'bg-brand-50',
                  )}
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

function PassengerCount({ value, onChange }: { value: number; onChange: (count: number) => void }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-700">
        Passengers
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="tap block w-full appearance-none rounded-xl border border-slate-500 bg-white px-3 py-3 text-lg font-semibold text-slate-900"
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

function DatePicker({ value, onChange }: { value: string; onChange: (date: string) => void }) {
  const today = todayIso()
  const days = Array.from({ length: DAYS_AHEAD }, (_, i) => addDays(today, i))
  const custom = !days.includes(value)
  const name = useId()
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium text-slate-700">Travel date</legend>
      <div className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pt-1 pb-2">
        {days.map((day, i) => {
          const [weekday, ...rest] = formatDate(day).split(' ')
          return (
            <label
              key={day}
              className={cx(
                'tap flex shrink-0 cursor-pointer snap-start flex-col items-center rounded-xl px-3 py-1.5 ring-1 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand-700',
                value === day ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-slate-800 ring-slate-400',
              )}
            >
              <input
                type="radio"
                name={name}
                value={day}
                checked={value === day}
                onChange={() => onChange(day)}
                className="sr-only"
              />
              <span className="text-xs">{i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : weekday.replace(',', '')}</span>
              <span className="font-semibold">{rest.join(' ')}</span>
            </label>
          )
        })}
      </div>
      <label className="mt-1 flex items-center gap-2 text-sm text-slate-700">
        Other date
        <input
          type="date"
          min={today}
          value={value}
          onChange={(e) => e.target.value && onChange(e.target.value)}
          className={cx('tap rounded-lg border px-2 py-1', custom ? 'border-brand-700 font-semibold' : 'border-slate-400')}
        />
      </label>
    </fieldset>
  )
}

function stationName(stations: Station[], code: string) {
  const found = stations.find((s) => s.code === code || s.name === code)
  return stationLabel(found?.name ?? code)
}

function NextTrip() {
  const tickets = useWallet()
  const today = todayIso()
  const next = tickets.data?.find((t) => t.serviceDate >= today)
  if (!next) return null
  return (
    <section aria-labelledby="next-trip" className="mb-6">
      <SectionTitle id="next-trip">Your next trip</SectionTitle>
      <Link
        to={`/tickets/${next.ticketId}`}
        className="flex items-center gap-3 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 hover:ring-brand-600"
      >
        <span className="rounded-xl bg-brand-100 p-2 text-brand-800">
          <TicketIcon />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">
            {next.trainCode} · {hhmm(next.departAt)} {stationLabel(next.origin)} → {stationLabel(next.destination)}
          </span>
          <span className="block text-sm text-slate-600">
            {formatDate(next.serviceDate)} · Seat {next.seatNo} · Opens offline
          </span>
        </span>
        <ArrowRightIcon className="text-slate-500" />
      </Link>
    </section>
  )
}

function Favourites({ date, passengers, stations }: { date: string; passengers: number; stations: Station[] }) {
  const favourites = useFavourites()
  if (!favourites.data?.length) return null
  return (
    <section aria-labelledby="favourites" className="mb-6">
      <SectionTitle id="favourites">Favourite trains</SectionTitle>
      <ul className="space-y-2">
        {favourites.data.map((f) => (
          <li key={f.key}>
            <Link
              to={`/results?${new URLSearchParams({
                from: f.origin,
                to: f.destination,
                date,
                passengers: String(passengers),
                train: f.trainCode,
              })}`}
              className="flex items-center gap-3 rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200 hover:ring-brand-600"
            >
              <StarIcon filled className="text-amber-600" />
              <span className="flex-1">
                <span className="font-semibold">{f.trainCode}</span>{' '}
                <span className="text-slate-700">
                  {stationName(stations, f.origin)} → {stationName(stations, f.destination)}
                </span>
              </span>
              <ArrowRightIcon className="text-slate-500" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}

function SignInHint() {
  return (
    <p className="mt-6 text-center text-sm text-slate-700">
      <Link to="/login" className="font-semibold text-brand-800 underline">
        Sign in
      </Link>{' '}
      to keep your searches and passengers across devices.
    </p>
  )
}

function RecentSearches({ passengers, stations }: { passengers: number; stations: Station[] }) {
  const recent = useRecentSearches()
  const clear = useClearRecentSearches()
  const today = todayIso()
  if (!recent.data?.length) return null
  return (
    <section aria-labelledby="recent">
      <SectionTitle
        id="recent"
        action={
          <Button variant="ghost" className="text-sm" onClick={() => clear.mutate()}>
            Clear
          </Button>
        }
      >
        Recent searches
      </SectionTitle>
      <ul className="divide-y divide-slate-200 rounded-2xl bg-white ring-1 ring-slate-200">
        {recent.data.map((r) => {
          const date = r.date < today ? today : r.date
          return (
            <li key={`${r.origin}-${r.destination}`}>
              <Link
                to={`/results?${new URLSearchParams({
                  from: r.origin,
                  to: r.destination,
                  date,
                  passengers: String(passengers),
                })}`}
                className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50"
              >
                <span className="flex-1">
                  <span className="font-medium">
                    {stationName(stations, r.origin)} → {stationName(stations, r.destination)}
                  </span>
                  <span className="block text-sm text-slate-600">{formatDate(date)}</span>
                </span>
                <ArrowRightIcon className="text-slate-500" />
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
