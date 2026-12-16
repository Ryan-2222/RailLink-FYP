import { useId, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import type { JourneyOffer, Station } from '@/lib/api/types'
import { boardingPasses } from '../../../../shared/src/tickets.ts'
import { useSession } from '@/lib/auth'
import { addDays, durationMinutes, formatDate, formatDuration, formatMoney, hhmm, nowLocalStamp, todayIso } from '@/lib/format'
import { stationLabel } from '@/lib/stations'
import { useOnline, usePageTitle } from '@/lib/hooks'
import {
  useAddRecentSearch,
  useClearRecentSearches,
  useFavourites,
  useRecentSearches,
  useSaveStationPrefs,
  useSearch,
  useStationPrefs,
  useStations,
  useBookings,
} from '@/lib/queries'
import { ArrowRightIcon, StarIcon, TicketIcon } from '@/components/icons'
import { Alert, Button, Card, cx, Panel, Skeleton } from '@/components/ui'
import { PassengerCount, StationPair, ZERO_PASSENGER_MESSAGE, searchParty, stationName } from './SearchFields'

const DAYS_AHEAD = 7
const BOARD_ROWS = 6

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
    if (searchParty(passengers) == null) return setError(ZERO_PASSENGER_MESSAGE)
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

      <section className="mb-6 min-w-0 rounded-lg border border-slate-200 bg-white">
        <div className="border-b border-slate-200 px-4 py-4 lg:px-6">
          <p className="text-2xl font-bold tracking-tight text-slate-900">Where to today?</p>
          <p className="text-slate-600">High-speed rail across the Greater Bay Area</p>
        </div>
        <form
          onSubmit={submit}
          noValidate
          aria-label="Search trains"
          className="grid min-w-0 grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_8rem_auto] lg:items-end lg:gap-x-4 lg:p-6"
        >
          {stations.isPending ? (
            <div role="status" className="grid gap-3 lg:grid-cols-2">
              <span className="sr-only">Loading stations</span>
              <Skeleton className="h-12" />
              <Skeleton className="h-12" />
            </div>
          ) : stations.isError && list.length === 0 ? (
            <Alert kind="error" title="Stations could not be loaded">
              Connect to the internet once so the station list can be saved on this device.
            </Alert>
          ) : (
            <StationPair stations={list} origin={origin} destination={destination} onChange={setStations} />
          )}

          <PassengerCount
            value={passengers}
            invalid={error === ZERO_PASSENGER_MESSAGE}
            onChange={(count) => {
              setPassengers(count)
              if (searchParty(count) != null) {
                setError((current) => (current === ZERO_PASSENGER_MESSAGE ? null : current))
              }
            }}
          />

          <DatePicker value={date} onChange={setDate} className="lg:col-span-full lg:row-start-2" />

          {error && (
            <div className="lg:col-span-full">
              <Alert kind="error">{error}</Alert>
            </div>
          )}
          <Button type="submit" block disabled={list.length === 0} className="lg:col-start-3 lg:row-start-1 lg:px-8">
            Search trains
          </Button>
        </form>
      </section>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="space-y-6 lg:order-2">
          <NextTrip />
          {session ? (
            <>
              <Favourites
                date={date}
                passengers={passengers}
                stations={list}
                onEmptyParty={() => setError(ZERO_PASSENGER_MESSAGE)}
              />
              <RecentSearches
                passengers={passengers}
                stations={list}
                onEmptyParty={() => setError(ZERO_PASSENGER_MESSAGE)}
              />
            </>
          ) : (
            <SignInHint />
          )}
        </div>
        <div className="min-w-0 lg:order-1">
          <Departures origin={origin} destination={destination} date={date} passengers={passengers} stations={list} />
        </div>
      </div>
    </>
  )
}

function DatePicker({ value, onChange, className }: { value: string; onChange: (date: string) => void; className?: string }) {
  const today = todayIso()
  const days = Array.from({ length: DAYS_AHEAD }, (_, i) => addDays(today, i))
  const custom = !days.includes(value)
  const name = useId()
  const legendId = useId()
  return (
    // The day chips wrap onto another line when the row is narrower than all
    // seven. A horizontal scroller here widened the whole page.
    <div className={cx('w-full min-w-0', className)}>
      <div role="group" aria-labelledby={legendId} className="min-w-0">
      <div id={legendId} className="mb-1 text-sm font-medium text-slate-700">
        Travel date
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
          {days.map((day, i) => {
            const [weekday, ...rest] = formatDate(day).split(' ')
            return (
              <label
                key={day}
                className={cx(
                  'tap flex shrink-0 cursor-pointer snap-start flex-col items-center rounded-lg px-3 py-1.5 ring-1 has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand-700',
                  value === day
                    ? 'bg-brand-700 text-white ring-brand-700'
                    : 'bg-white text-slate-800 ring-slate-400 hover:bg-slate-50',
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
        <label className="flex items-center gap-2 text-sm text-slate-700">
          Other date
          <input
            type="date"
            min={today}
            value={value}
            onChange={(e) => e.target.value && onChange(e.target.value)}
            className={cx('tap rounded-lg border px-2 py-1', custom ? 'border-brand-700 font-semibold' : 'border-slate-400')}
          />
        </label>
      </div>
      </div>
    </div>
  )
}

function resultsHref(origin: string, destination: string, date: string, passengers: number, train?: string) {
  const params = new URLSearchParams({ from: origin, to: destination, date, passengers: String(passengers) })
  if (train) params.set('train', train)
  return `/results?${params}`
}

/**
 * The next trains for the stations and date on the form. This is the same
 * search the results page runs, so opening the results is instant.
 */
function Departures({
  origin,
  destination,
  date,
  passengers,
  stations,
}: {
  origin: string
  destination: string
  date: string
  passengers: number
  stations: Station[]
}) {
  const online = useOnline()
  const party = searchParty(passengers)
  const ready = Boolean(origin && destination && origin !== destination)
  const canSearch = ready && party != null
  const results = useSearch(canSearch ? origin : '', canSearch ? destination : '', date, party ?? undefined)
  const now = nowLocalStamp()
  const offers = (results.data ?? []).filter((row): row is JourneyOffer => Array.isArray(row.legs) && row.legs.length > 0)
  const upcoming = offers
    .filter((offer) => !offer.depart_at || offer.depart_at.slice(0, 16) > now)
    .sort((a, b) => (a.depart_at ?? '').localeCompare(b.depart_at ?? ''))
  const rows = upcoming.slice(0, BOARD_ROWS)

  return (
    <Panel
      title="Departures"
      subtitle={
        ready
          ? `${stationName(stations, origin)} → ${stationName(stations, destination)} · ${formatDate(date)}`
          : 'Choose two stations to see the trains between them.'
      }
      action={
        ready &&
        party != null &&
        offers.length > 0 && (
          <Link
            to={resultsHref(origin, destination, date, passengers)}
            className="tap inline-flex items-center gap-1 text-sm font-semibold text-brand-800 hover:underline"
          >
            All {offers.length} on this date
            <ArrowRightIcon className="size-4" />
          </Link>
        )
      }
      bodyClassName=""
    >
      {!ready ? (
        <p className="px-4 py-6 text-sm text-slate-600">Nothing to show yet.</p>
      ) : party == null ? (
        <p className="px-4 py-6 text-sm text-slate-700">{ZERO_PASSENGER_MESSAGE}</p>
      ) : results.isPending ? (
        results.fetchStatus === 'paused' ? (
          <p className="px-4 py-6 text-sm text-slate-700">
            You are offline and this route has not been saved on this device.
          </p>
        ) : (
          <div className="space-y-2 p-4" aria-hidden="true">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </div>
        )
      ) : results.isError && !results.data ? (
        <p className="px-4 py-6 text-sm text-slate-700">The departures could not be loaded. Use Search trains to try again.</p>
      ) : rows.length === 0 ? (
        <p className="px-4 py-6 text-sm text-slate-700">
          {offers.length === 0 ? 'No trains run between these stations on this date.' : 'Every train on this date has left.'}
        </p>
      ) : (
        <>
          <table className="data-table stack">
            <thead>
              <tr>
                <th scope="col">Departs</th>
                <th scope="col">Arrives</th>
                <th scope="col">Duration</th>
                <th scope="col">Train</th>
                <th scope="col">Seats</th>
                <th scope="col" className="text-right">
                  Fare
                </th>
                <th scope="col">
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((offer) => {
                const codes = offer.legs.map((leg) => leg.train_code).join(' + ')
                const remaining = Math.min(...offer.legs.map((leg) => leg.remaining_seats))
                return (
                  <tr key={offer.legs.map((leg) => leg.schedule_id).join('-')}>
                    <td data-label="Departs" className="text-base font-semibold tabular-nums">
                      {hhmm(offer.depart_at)}
                    </td>
                    <td data-label="Arrives" className="text-base tabular-nums">
                      {hhmm(offer.arrive_at)}
                    </td>
                    <td data-label="Duration" className="text-slate-700">
                      {formatDuration(durationMinutes(offer.depart_at, offer.arrive_at))}
                    </td>
                    <td data-label="Train">
                      <span className="font-medium">{codes}</span>
                      {offer.changes > 0 && <span className="text-slate-600"> · 1 change</span>}
                    </td>
                    <td
                      data-label="Seats"
                      className={remaining === 0 ? 'text-red-700' : remaining <= 5 ? 'font-semibold text-amber-800' : 'text-slate-700'}
                    >
                      {remaining === 0 ? 'Sold out' : `${remaining} left`}
                    </td>
                    <td data-label="Fare" className="text-right font-semibold tabular-nums">
                      {formatMoney(offer.fare)}
                    </td>
                    <td className="text-right">
                      <Link
                        to={resultsHref(origin, destination, date, passengers, offer.legs[0].train_code)}
                        className="font-semibold text-brand-800 hover:underline"
                      >
                        View<span className="sr-only"> {codes} at {hhmm(offer.depart_at)}</span>
                      </Link>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!online && (
            <p className="border-t border-slate-200 px-4 py-2 text-xs text-slate-600">
              Saved {new Date(results.dataUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. Seats may have changed.
            </p>
          )}
        </>
      )}
    </Panel>
  )
}

function NextTrip() {
  const bookings = useBookings()
  const online = useOnline()
  const session = useSession()
  if (!online || !session || !bookings.isSuccess) return null
  const today = todayIso()
  const next = boardingPasses(bookings.data).find((t) => t.serviceDate >= today)
  if (!next) return null
  return (
    <Panel title="Your next trip" bodyClassName="">
      <Link to={`/tickets/${next.ticketId}`} className="flex items-center gap-3 rounded-b-lg p-4 hover:bg-slate-50">
        <span className="rounded-lg bg-brand-100 p-2 text-brand-800">
          <TicketIcon />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">
            {next.trainCode} · {hhmm(next.departAt)} {stationLabel(next.origin)} → {stationLabel(next.destination)}
          </span>
          <span className="block text-sm text-slate-600">
            {formatDate(next.serviceDate)} · Seat {next.seatNo}
          </span>
        </span>
        <ArrowRightIcon className="text-slate-500" />
      </Link>
    </Panel>
  )
}

function Favourites({
  date,
  passengers,
  stations,
  onEmptyParty,
}: {
  date: string
  passengers: number
  stations: Station[]
  onEmptyParty: () => void
}) {
  const favourites = useFavourites()
  if (!favourites.data?.length) return null
  return (
    <Panel title="Favourite trains" bodyClassName="">
      <ul className="divide-y divide-slate-200">
        {favourites.data.map((f) => (
          <li key={f.key}>
            <Link
              to={resultsHref(f.origin, f.destination, date, passengers, f.trainCode)}
              onClick={(event) => {
                if (searchParty(passengers) != null) return
                event.preventDefault()
                onEmptyParty()
              }}
              className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50"
            >
              <StarIcon filled className="text-amber-600" />
              <span className="min-w-0 flex-1">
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
    </Panel>
  )
}

function SignInHint() {
  return (
    <Card>
      <p className="text-sm text-slate-700">
        <Link to="/login" className="font-semibold text-brand-800 underline">
          Sign in
        </Link>{' '}
        to keep your searches and passengers across devices.
      </p>
    </Card>
  )
}

function RecentSearches({
  passengers,
  stations,
  onEmptyParty,
}: {
  passengers: number
  stations: Station[]
  onEmptyParty: () => void
}) {
  const recent = useRecentSearches()
  const clear = useClearRecentSearches()
  const today = todayIso()
  if (!recent.data?.length) return null
  return (
    <Panel
      title="Recent searches"
      action={
        <Button variant="ghost" size="sm" onClick={() => clear.mutate()}>
          Clear
        </Button>
      }
      bodyClassName=""
    >
      <ul className="divide-y divide-slate-200">
        {recent.data.map((r) => {
          const date = r.date < today ? today : r.date
          return (
            <li key={`${r.origin}-${r.destination}`}>
              <Link
                to={resultsHref(r.origin, r.destination, date, passengers)}
                onClick={(event) => {
                  if (searchParty(passengers) != null) return
                  event.preventDefault()
                  onEmptyParty()
                }}
                className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50"
              >
                <span className="min-w-0 flex-1">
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
    </Panel>
  )
}
