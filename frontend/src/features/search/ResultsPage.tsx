import { useId, useState, type FormEvent, type MouseEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { JourneyOffer } from '@/lib/api/types'
import { favouriteKey } from '@/lib/api/userData'
import { errorMessage } from '@/lib/api/client'
import {
  addDays,
  durationMinutes,
  formatDate,
  formatDuration,
  formatLongDate,
  formatMoney,
  hhmm,
  nowLocalStamp,
  spokenDuration,
  todayIso,
} from '@/lib/format'
import { useOnline, usePageTitle } from '@/lib/hooks'
import { stationLabel, stationPath } from '@/lib/stations'
import { useAddRecentSearch, useFavourites, useSearch, useStations, useToggleFavourite } from '@/lib/queries'
import { ArrowRightIcon, ChevronLeftIcon, StarIcon } from '@/components/icons'
import { Alert, Button, cx, Empty, LoadingList, PageHeader, Panel, SelectField } from '@/components/ui'
import { PassengerCount, StationPair, ZERO_PASSENGER_MESSAGE, searchParty } from './SearchFields'

type SortKey = 'depart' | 'duration' | 'fare'

interface Filters {
  sort: SortKey
  directOnly: boolean
  hideDeparted: boolean
  hideSoldOut: boolean
  after: string
}

const NO_FILTERS: Filters = { sort: 'depart', directOnly: false, hideDeparted: false, hideSoldOut: false, after: '' }

/**
 * Column timetable only when the middle pane is at least 50rem. At 1280 the
 * filter, list and details panes leave less than that, and a seven-column
 * grid then crushes the train name to nothing. Below 50rem each journey stays
 * a full-width card, so the train and the change stay readable.
 * The tracks are `.results-board-grid` in styles.css, shared with the column headings.
 */
const ROW_GRID = 'results-board-grid'

const offerId = (offer: JourneyOffer) => offer.legs.map((leg) => leg.schedule_id).join('-')
const seatsLeft = (offer: JourneyOffer) => Math.min(...offer.legs.map((leg) => leg.remaining_seats))
const hasDeparted = (offer: JourneyOffer, now: string) => Boolean(offer.depart_at && offer.depart_at.slice(0, 16) <= now)
const minutesOf = (offer: JourneyOffer) => durationMinutes(offer.depart_at, offer.arrive_at) ?? Number.MAX_SAFE_INTEGER

type JourneyGroupId = 'direct' | 'one' | 'multi'

interface JourneyGroup {
  id: JourneyGroupId
  title: string
  detail: string
  offers: JourneyOffer[]
}

/** "1 change" stays singular. Two or more reads as a count. */
function changeLabel(changes: number): string {
  return changes === 1 ? '1 change' : `${changes} changes`
}

/**
 * Direct, then one interchange, then two or more changes.
 * The list is already sorted, and that order is kept inside each section.
 * The 2+ section is omitted when every indirect journey is a single change,
 * and an empty section is omitted so a filter does not leave a blank heading.
 */
function groupJourneyOffers(offers: JourneyOffer[]): JourneyGroup[] {
  const direct: JourneyOffer[] = []
  const one: JourneyOffer[] = []
  const multi: JourneyOffer[] = []
  for (const offer of offers) {
    const changes = offer.changes ?? 0
    if (changes >= 2) multi.push(offer)
    else if (changes === 1) one.push(offer)
    else direct.push(offer)
  }
  const groups: JourneyGroup[] = []
  if (direct.length > 0) {
    groups.push({ id: 'direct', title: 'Direct', detail: 'No change of train', offers: direct })
  }
  if (one.length > 0) {
    groups.push({
      id: 'one',
      title: multi.length > 0 ? '1 change' : 'Interchange',
      detail: 'One change of train',
      offers: one,
    })
  }
  if (multi.length > 0) {
    groups.push({ id: 'multi', title: '2+ changes', detail: 'Two or more changes', offers: multi })
  }
  return groups
}

const GROUP_CHROME: Record<JourneyGroupId, { surface: string; mark: string }> = {
  direct: { surface: 'bg-brand-100 max-lg:ring-brand-700', mark: 'bg-brand-700' },
  one: { surface: 'bg-amber-100 max-lg:ring-amber-600', mark: 'bg-amber-600' },
  multi: { surface: 'bg-slate-200 max-lg:ring-slate-600', mark: 'bg-slate-600' },
}

export function ResultsPage() {
  const [params, setParams] = useSearchParams()
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const date = params.get('date') ?? todayIso()
  const highlight = params.get('train')
  const chosen = params.get('sel')
  const rawParty = params.get('passengers')
  const requested = rawParty === null ? Number.NaN : Number(rawParty)
  const passengers = searchParty(requested) ?? undefined
  const zeroPassengers = requested === 0
  const stations = useStations()
  const online = useOnline()
  const results = useSearch(zeroPassengers ? '' : from, zeroPassengers ? '' : to, date, passengers)
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const [showFilters, setShowFilters] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const offers = (results.data ?? []).filter((row): row is JourneyOffer => Array.isArray(row.legs) && row.legs.length > 0)

  const name = (code: string) => stationLabel(stations.data?.find((s) => s.code === code)?.name ?? code)
  usePageTitle(`${name(from)} to ${name(to)}, ${formatDate(date)}`)

  const setDate = (next: string) => {
    const updated = new URLSearchParams(params)
    updated.set('date', next)
    updated.delete('train')
    updated.delete('sel')
    setParams(updated, { replace: true })
  }
  const select = (id: string | null) => {
    const updated = new URLSearchParams(params)
    if (id) updated.set('sel', id)
    else updated.delete('sel')
    setParams(updated, { replace: true, preventScrollReset: true })
  }

  const now = nowLocalStamp()
  const groupHeading = useId()
  // Sort first, then classify. Section order stays direct, one change, then
  // two or more, and the selected sort only reorders journeys inside a section.
  const sorted = offers
    .filter((offer) => !filters.directOnly || offer.changes === 0)
    .filter((offer) => !filters.hideDeparted || !hasDeparted(offer, now))
    .filter((offer) => !filters.hideSoldOut || seatsLeft(offer) > 0)
    .filter((offer) => !filters.after || hhmm(offer.depart_at) >= filters.after)
    .sort((a, b) =>
      filters.sort === 'duration'
        ? minutesOf(a) - minutesOf(b)
        : filters.sort === 'fare'
          ? Number(a.fare) - Number(b.fare)
          : (a.depart_at ?? '').localeCompare(b.depart_at ?? ''),
    )
  const groups = groupJourneyOffers(sorted)
  const shown = groups.flatMap((group) => group.offers)
  const hidden = offers.length - shown.length
  const filtering = hidden > 0 || filters.sort !== 'depart'

  // Marked only when the value really is better than another row's.
  const bookable = shown.filter((offer) => !hasDeparted(offer, now) && seatsLeft(offer) > 0)
  const fastest = Math.min(...bookable.map(minutesOf))
  const cheapest = Math.min(...bookable.map((offer) => Number(offer.fare)))
  const markFastest = bookable.some((offer) => minutesOf(offer) > fastest)
  const markCheapest = bookable.some((offer) => Number(offer.fare) > cheapest)

  const picked = shown.find((offer) => offerId(offer) === chosen)
  const inspected = picked ?? bookable[0] ?? shown[0]

  return (
    <>
      <PageHeader
        back="/"
        title={`${name(from)} → ${name(to)}`}
        subtitle={passengers ? `${formatLongDate(date)} · ${passengers} passenger${passengers === 1 ? '' : 's'}` : formatLongDate(date)}
      />

      <div className="mb-4 space-y-3">
        <div className="flex gap-2 lg:hidden">
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={showSearch}
            aria-controls="change-search"
            onClick={() => setShowSearch((value) => !value)}
          >
            Change search
          </Button>
          <Button
            variant="secondary"
            size="sm"
            aria-expanded={showFilters}
            aria-controls="result-filters"
            onClick={() => setShowFilters((value) => !value)}
          >
            Sort and filter{filtering ? ' (on)' : ''}
          </Button>
        </div>
        <div id="change-search" className={cx(showSearch ? 'block' : 'hidden', 'lg:block')}>
          <SearchBar
            key={`${from}|${to}|${date}|${zeroPassengers ? 0 : (passengers ?? 1)}`}
            from={from}
            to={to}
            date={date}
            passengers={zeroPassengers ? 0 : (passengers ?? 1)}
            onSearch={(next) => {
              setShowSearch(false)
              setParams(new URLSearchParams(next))
            }}
          />
        </div>
        <DateStrip date={date} onChange={setDate} />
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[13rem_minmax(0,1fr)] xl:grid-cols-[13rem_minmax(0,1fr)_20rem]">
        <div id="result-filters" className={cx(showFilters ? 'block' : 'hidden', 'lg:sticky lg:top-24 lg:block')}>
          <FilterPanel filters={filters} onChange={setFilters} />
        </div>

        <div className="@container/board min-w-0">
          <div aria-live="polite" className="mb-2 min-h-5 text-sm text-slate-600">
            {results.isSuccess &&
              (results.isFetching
                ? 'Updating…'
                : `${shown.length} journey${shown.length === 1 ? '' : 's'} found${hidden > 0 ? ` · ${hidden} hidden by filters` : ''}${
                    !online ? ` · saved ${new Date(results.dataUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''
                  }`)}
          </div>

          {zeroPassengers ? (
            <Alert kind="error">{ZERO_PASSENGER_MESSAGE}</Alert>
          ) : results.isPending ? (
            results.fetchStatus === 'paused' ? (
              <Alert kind="warning" title="You are offline">
                This search has not been saved on this device. Try again when you have a connection.
              </Alert>
            ) : (
              <LoadingList label="Searching trains" />
            )
          ) : results.isError && !results.data ? (
            <Alert kind="error" title="Search failed" action={<Button variant="secondary" onClick={() => results.refetch()}>Try again</Button>}>
              {errorMessage(results.error)}
            </Alert>
          ) : offers.length === 0 ? (
            <Empty
              title={passengers && passengers > 1 ? `No journeys with ${passengers} free seats` : 'No journeys on this date'}
            >
              {passengers
                ? 'Try fewer passengers, another day, or check that the train calls at both stations.'
                : 'Try another day, or check the station names.'}
            </Empty>
          ) : shown.length === 0 ? (
            <Empty
              title="No journeys match these filters"
              action={
                <Button variant="secondary" onClick={() => setFilters(NO_FILTERS)}>
                  Clear filters
                </Button>
              }
            />
          ) : (
            <div className="space-y-6">
              {groups.map((group) => {
                const headingId = `${groupHeading}-${group.id}`
                const chrome = GROUP_CHROME[group.id]
                const count = group.offers.length
                return (
                  <section
                    key={group.id}
                    aria-labelledby={headingId}
                    className="lg:overflow-x-auto lg:rounded-lg lg:border lg:border-slate-200 lg:bg-white"
                  >
                    <div
                      className={cx(
                        'mb-3 flex items-stretch gap-3 px-4 py-3 max-lg:rounded-lg max-lg:ring-1 max-lg:ring-inset lg:mb-0 lg:border-b lg:border-slate-200',
                        chrome.surface,
                      )}
                    >
                      <span aria-hidden="true" className={cx('w-1.5 shrink-0 rounded-full', chrome.mark)} />
                      <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                        <div className="min-w-0">
                          <h2 id={headingId} className="text-base font-semibold text-slate-900">
                            {group.title}
                          </h2>
                          <p className="text-sm text-slate-700">{group.detail}</p>
                        </div>
                        <p className="text-sm font-medium text-slate-700">
                          {count} {count === 1 ? 'journey' : 'journeys'}
                        </p>
                      </div>
                    </div>
                    <div
                      aria-hidden="true"
                      className={cx(
                        ROW_GRID,
                        'results-board-head border-b border-slate-200 bg-slate-50 py-2 text-xs font-semibold tracking-wide text-slate-600 uppercase',
                      )}
                    >
                      <span>Depart</span>
                      <span>Arrive</span>
                      <span>Duration</span>
                      <span>Train</span>
                      <span>Seats</span>
                      <span className="text-right">Fare</span>
                      <span className="w-[9.5rem]" />
                    </div>
                    <ul className="space-y-3 lg:space-y-0 lg:divide-y lg:divide-slate-200">
                      {group.offers.map((offer) => (
                        <JourneyRow
                          key={offer.legs.map((leg) => `${leg.schedule_id}-${leg.board_station_id}-${leg.alight_station_id}`).join('+')}
                          offer={offer}
                          from={from}
                          to={to}
                          passengers={passengers ?? 1}
                          highlighted={offer.legs.some((leg) => leg.train_code === highlight)}
                          open={chosen === offerId(offer)}
                          inspected={inspected === offer}
                          fastest={markFastest && minutesOf(offer) === fastest}
                          cheapest={markCheapest && Number(offer.fare) === cheapest}
                          onToggle={() => select(chosen === offerId(offer) ? null : offerId(offer))}
                        />
                      ))}
                    </ul>
                  </section>
                )
              })}
            </div>
          )}
        </div>

        {inspected && (
          <aside aria-label="Journey details" className="hidden xl:sticky xl:top-24 xl:block">
            <div className="rounded-lg border border-slate-200 bg-white">
              <h2 className="border-b border-slate-200 px-4 py-3 text-base font-semibold text-slate-900">Journey details</h2>
              <div className="p-4">
                <JourneyDetails offer={inspected} passengers={passengers ?? 1} action />
              </div>
            </div>
          </aside>
        )}
      </div>
    </>
  )
}

function bookHref(offer: JourneyOffer): string {
  const [first, second] = offer.legs
  if (!second) {
    return `/book/${first.schedule_id}?${new URLSearchParams({
      board: String(first.board_station_id),
      alight: String(first.alight_station_id),
    })}`
  }
  return `/book/journey?${new URLSearchParams({
    l1: String(first.schedule_id),
    b1: String(first.board_station_id),
    a1: String(first.alight_station_id),
    l2: String(second.schedule_id),
    b2: String(second.board_station_id),
    a2: String(second.alight_station_id),
  })}`
}

/* Change the stations, date, or party size without going back to the home page. */
function SearchBar({
  from,
  to,
  date,
  passengers,
  onSearch,
}: {
  from: string
  to: string
  date: string
  passengers: number
  onSearch: (params: Record<string, string>) => void
}) {
  const stations = useStations()
  const addRecent = useAddRecentSearch()
  const dateId = useId()
  const [draft, setDraft] = useState({ origin: from, destination: to })
  const [day, setDay] = useState(date)
  const [count, setCount] = useState(passengers)
  const [error, setError] = useState<string | null>(null)
  const list = stations.data ?? []

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const { origin, destination } = draft
    if (!origin || !destination) return setError('Choose where you are leaving from and going to.')
    if (origin === destination) return setError('The two stations must be different.')
    if (searchParty(count) == null) return setError(ZERO_PASSENGER_MESSAGE)
    setError(null)
    addRecent.mutate({ origin, destination, date: day, at: Date.now() })
    onSearch({ from: origin, to: destination, date: day, passengers: String(count) })
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="Change search"
      className="grid gap-3 rounded-lg border border-slate-200 bg-white p-4 lg:grid-cols-[minmax(0,1fr)_11rem_7rem_auto] lg:items-end lg:gap-x-4"
    >
      <StationPair
        stations={list}
        origin={draft.origin}
        destination={draft.destination}
        onChange={(next) => {
          setError(null)
          if (next.origin.trim() && next.destination.trim()) setDraft(next)
        }}
      />
      <div>
        <label htmlFor={dateId} className="mb-1 block text-sm font-medium text-slate-700">
          Travel date
        </label>
        <input
          id={dateId}
          type="date"
          min={todayIso()}
          value={day}
          onChange={(event) => event.target.value && setDay(event.target.value)}
          className="tap block w-full rounded-lg border border-slate-500 bg-white px-3 py-2.5 text-base font-semibold text-slate-900"
        />
      </div>
      <PassengerCount
        value={count}
        invalid={error === ZERO_PASSENGER_MESSAGE}
        onChange={(next) => {
          setCount(next)
          if (searchParty(next) != null) setError((current) => (current === ZERO_PASSENGER_MESSAGE ? null : current))
        }}
      />
      <Button type="submit" variant="secondary" disabled={list.length === 0}>
        Update search
      </Button>
      {error && (
        <div className="lg:col-span-full">
          <Alert kind="error">{error}</Alert>
        </div>
      )}
    </form>
  )
}

/* A week of dates around the one on screen. Fares are not shown: the API prices a journey, not a day. */
function DateStrip({ date, onChange }: { date: string; onChange: (date: string) => void }) {
  const today = todayIso()
  const earliest = addDays(date, -3)
  const start = earliest < today ? today : earliest
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i))
  const canGoBack = date > today
  return (
    <nav aria-label="Change date" className="flex items-stretch gap-1 rounded-lg border border-slate-200 bg-white p-1">
      <Button variant="ghost" size="sm" disabled={!canGoBack} onClick={() => onChange(addDays(date, -1))}>
        <ChevronLeftIcon className="size-5" />
        <span className="sr-only sm:not-sr-only">Previous day</span>
      </Button>
      <ul className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
        {days.map((day) => {
          const [weekday, ...rest] = formatDate(day).split(' ')
          const current = day === date
          return (
            <li key={day} className={cx('min-w-[4.5rem] flex-1', !current && 'hidden md:block')}>
              <button
                type="button"
                aria-current={current ? 'date' : undefined}
                onClick={() => onChange(day)}
                className={cx(
                  'flex min-h-11 w-full flex-col items-center justify-center rounded-md px-2 py-1 text-sm',
                  current ? 'bg-brand-700 font-semibold text-white' : 'text-slate-700 hover:bg-slate-100',
                )}
              >
                <span className="text-xs">{day === today ? 'Today' : weekday.replace(',', '')}</span>
                <span className="font-semibold">{rest.join(' ')}</span>
              </button>
            </li>
          )
        })}
      </ul>
      <Button variant="ghost" size="sm" onClick={() => onChange(addDays(date, 1))}>
        <span className="sr-only sm:not-sr-only">Next day</span>
        <ArrowRightIcon className="size-5" />
      </Button>
    </nav>
  )
}

function FilterPanel({ filters, onChange }: { filters: Filters; onChange: (filters: Filters) => void }) {
  const sortName = useId()
  const sorts: { value: SortKey; label: string }[] = [
    { value: 'depart', label: 'Earliest departure' },
    { value: 'duration', label: 'Shortest journey' },
    { value: 'fare', label: 'Lowest fare' },
  ]
  const toggles: { key: 'directOnly' | 'hideDeparted' | 'hideSoldOut'; label: string }[] = [
    { key: 'directOnly', label: 'Direct trains only' },
    { key: 'hideDeparted', label: 'Hide departed trains' },
    { key: 'hideSoldOut', label: 'Hide sold-out trains' },
  ]
  const row = 'flex min-h-11 cursor-pointer items-center gap-3 text-sm text-slate-800 pointer-fine:min-h-8'
  return (
    <Panel title="Sort and filter" as="div" bodyClassName="space-y-4 p-4">
      <fieldset>
        <legend className="mb-1 text-xs font-semibold tracking-wide text-slate-600 uppercase">Sort by</legend>
        {sorts.map((sort) => (
          <label key={sort.value} className={row}>
            <input
              type="radio"
              name={sortName}
              checked={filters.sort === sort.value}
              onChange={() => onChange({ ...filters, sort: sort.value })}
              className="size-4 accent-brand-700"
            />
            {sort.label}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-xs font-semibold tracking-wide text-slate-600 uppercase">Show</legend>
        {toggles.map((toggle) => (
          <label key={toggle.key} className={row}>
            <input
              type="checkbox"
              checked={filters[toggle.key]}
              onChange={(event) => onChange({ ...filters, [toggle.key]: event.target.checked })}
              className="size-4 accent-brand-700"
            />
            {toggle.label}
          </label>
        ))}
      </fieldset>
      <SelectField label="Leaving after" value={filters.after} onChange={(event) => onChange({ ...filters, after: event.target.value })}>
        <option value="">Any time</option>
        {['06:00', '09:00', '12:00', '15:00', '18:00', '21:00'].map((time) => (
          <option key={time} value={time}>
            {time}
          </option>
        ))}
      </SelectField>
      <Button variant="ghost" size="sm" onClick={() => onChange(NO_FILTERS)}>
        Reset
      </Button>
    </Panel>
  )
}

function JourneyRow({
  offer,
  from,
  to,
  passengers,
  highlighted,
  open,
  inspected,
  fastest,
  cheapest,
  onToggle,
}: {
  offer: JourneyOffer
  from: string
  to: string
  passengers: number
  highlighted: boolean
  /** The passenger opened this row's details. */
  open: boolean
  /** This row is the one shown in the details column on a wide screen. */
  inspected: boolean
  fastest: boolean
  cheapest: boolean
  onToggle: () => void
}) {
  const favourites = useFavourites()
  const toggle = useToggleFavourite()
  const first = offer.legs[0]
  const transfer = offer.changes > 0
  const key = favouriteKey(first.train_code, from, to)
  const isFavourite = favourites.data?.some((f) => f.key === key) ?? false
  const minutes = durationMinutes(offer.depart_at, offer.arrive_at)
  const departed = hasDeparted(offer, nowLocalStamp())
  const remaining = seatsLeft(offer)
  const soldOut = remaining === 0
  const few = remaining <= 5
  const headingId = `journey-${offerId(offer)}`
  const detailsId = `${headingId}-details`
  const codes = offer.legs.map((leg) => leg.train_code).join(' + ')

  // A click anywhere on the row opens its details; the controls inside keep their own action.
  const onRowClick = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('a, button')) return
    onToggle()
  }

  return (
    <li>
      <article
        aria-labelledby={headingId}
        onClick={onRowClick}
        className={cx(
          ROW_GRID,
          'grid cursor-pointer grid-cols-2 items-center gap-x-3 gap-y-2 rounded-lg border bg-white p-4 lg:rounded-none lg:border-0 lg:py-3',
          highlighted ? 'border-amber-500 ring-1 ring-amber-500 lg:bg-amber-50 lg:ring-0' : 'border-slate-200',
          inspected && 'xl:bg-brand-50',
          !highlighted && !inspected && 'lg:hover:bg-slate-50',
        )}
      >
        <div className="col-span-2 flex items-start justify-between gap-2 @min-[50rem]/board:col-span-1 @min-[50rem]/board:col-start-4 @min-[50rem]/board:row-start-1 @min-[50rem]/board:items-center @min-[50rem]/board:justify-start">
          <div className="min-w-0">
            <h3 id={headingId} className="text-sm font-semibold text-slate-800">
              {transfer && (
                <span className="mr-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-950">
                  {changeLabel(offer.changes)}
                </span>
              )}
              <span className="sr-only">{transfer ? 'Journey ' : 'Train '}</span>
              {codes}
              <span className="sr-only">
                , departs {hhmm(offer.depart_at)}, arrives {hhmm(offer.arrive_at)}, {spokenDuration(minutes)}
                {transfer ? `, change at ${offer.interchange}` : ''}
              </span>
            </h3>
            {transfer && (
              <p className="mt-0.5 text-sm font-medium text-amber-950">
                Change at {stationLabel(offer.interchange)} · wait {offer.wait_minutes} min
              </p>
            )}
          </div>
          {!transfer && (
            <button
              type="button"
              aria-pressed={isFavourite}
              onClick={() =>
                toggle.mutate({
                  train: { id: 0, key, trainCode: first.train_code, origin: from, destination: to },
                  on: !isFavourite,
                })
              }
              className={cx(
                'tap -my-2 -mr-2 inline-flex shrink-0 items-center justify-center rounded-full hover:bg-amber-50 lg:mr-0',
                isFavourite ? 'text-amber-600' : 'text-slate-500',
              )}
            >
              <StarIcon filled={isFavourite} />
              <span className="sr-only">Favourite {first.train_code}</span>
            </button>
          )}
        </div>

        <div aria-hidden="true" className="@min-[50rem]/board:col-start-1 @min-[50rem]/board:row-start-1">
          <p className="text-2xl font-bold tabular-nums lg:text-lg">{hhmm(offer.depart_at)}</p>
          <p className="truncate text-sm text-slate-700 @min-[50rem]/board:hidden">{stationLabel(offer.origin)}</p>
        </div>
        <div aria-hidden="true" className="text-right @min-[50rem]/board:col-start-2 @min-[50rem]/board:row-start-1 @min-[50rem]/board:text-left">
          <p className="text-2xl font-bold tabular-nums lg:text-lg lg:font-semibold">{hhmm(offer.arrive_at)}</p>
          <p className="truncate text-sm text-slate-700 @min-[50rem]/board:hidden">{stationLabel(offer.destination)}</p>
        </div>
        <div aria-hidden="true" className="col-span-2 text-sm text-slate-600 @min-[50rem]/board:col-span-1 @min-[50rem]/board:col-start-3 @min-[50rem]/board:row-start-1">
          <span className="text-slate-800">{formatDuration(minutes)}</span>
          <span className="@min-[50rem]/board:hidden"> · </span>
          <span className="@min-[50rem]/board:block @min-[50rem]/board:text-xs">{transfer ? changeLabel(offer.changes) : 'Direct'}</span>
          {fastest && <span className="ml-2 text-xs font-semibold text-brand-800 @min-[50rem]/board:ml-0 @min-[50rem]/board:block">Fastest</span>}
        </div>

        <p
          className={cx(
            'text-sm @min-[50rem]/board:col-start-5 @min-[50rem]/board:row-start-1',
            soldOut ? 'text-red-700' : few ? 'font-semibold text-amber-800' : 'text-slate-600',
          )}
        >
          {soldOut ? 'Sold out' : `${remaining} seats left`}
        </p>
        <div className="text-right @min-[50rem]/board:col-start-6 @min-[50rem]/board:row-start-1">
          <p className="text-xl font-bold text-slate-900 tabular-nums lg:text-base">{formatMoney(offer.fare)}</p>
          {cheapest && <p className="text-xs font-semibold text-brand-800">Lowest fare</p>}
        </div>

        <div className="col-span-2 flex items-center justify-end gap-2 border-t border-slate-200 pt-3 @min-[50rem]/board:col-span-1 @min-[50rem]/board:col-start-7 @min-[50rem]/board:row-start-1 @min-[50rem]/board:w-[9.5rem] @min-[50rem]/board:border-0 @min-[50rem]/board:pt-0">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={onToggle}
            className="tap inline-flex items-center rounded-lg px-2 text-sm font-semibold text-brand-800 hover:bg-brand-50 pointer-fine:min-h-9"
          >
            Details<span className="sr-only"> of {codes}</span>
          </button>
          {departed || soldOut ? (
            <span className="rounded-lg bg-slate-200 px-3 py-2 text-sm font-semibold text-slate-700">
              {departed ? 'Departed' : 'Sold out'}
            </span>
          ) : (
            <Link
              to={bookHref(offer)}
              aria-describedby={headingId}
              className="tap inline-flex items-center gap-1 rounded-lg bg-brand-700 px-4 font-semibold text-white hover:bg-brand-800 pointer-fine:min-h-9 lg:px-3 lg:text-sm"
            >
              Select
              <ArrowRightIcon className="size-4" />
            </Link>
          )}
        </div>

        {/* On a wide screen the details column shows this instead. */}
        <div id={detailsId} className={cx('col-span-2 @min-[50rem]/board:col-span-full xl:hidden', !open && 'hidden')}>
          {open && (
            <div className="mt-1 rounded-lg bg-slate-50 p-4 ring-1 ring-slate-200 ring-inset">
              <JourneyDetails offer={offer} passengers={passengers} />
            </div>
          )}
        </div>
      </article>
    </li>
  )
}

/* Everything here comes from the search answer; nothing else is fetched. */
function JourneyDetails({ offer, passengers, action = false }: { offer: JourneyOffer; passengers: number; action?: boolean }) {
  const minutes = durationMinutes(offer.depart_at, offer.arrive_at)
  const departed = hasDeparted(offer, nowLocalStamp())
  const soldOut = seatsLeft(offer) === 0
  const total = Number(offer.fare) * passengers
  return (
    <div className="space-y-4 text-sm">
      <div>
        <p className="text-base font-semibold text-slate-900">
          {hhmm(offer.depart_at)} {stationLabel(offer.origin)} <span aria-hidden="true">→</span>
          <span className="sr-only"> to </span> {hhmm(offer.arrive_at)} {stationLabel(offer.destination)}
        </p>
        <p className="text-slate-600">
          {formatDate(offer.service_date)} · {formatDuration(minutes)} · {offer.changes > 0 ? changeLabel(offer.changes) : 'Direct'}
        </p>
      </div>

      <ol className="space-y-3">
        {offer.legs.map((leg, index) => (
          <li key={`${leg.schedule_id}-${leg.board_station_id}`}>
            {index > 0 && (
              <p className="mb-3 rounded-md bg-amber-50 px-3 py-2 font-medium text-amber-950 ring-1 ring-amber-200 ring-inset">
                Change at {stationLabel(offer.interchange)} · wait {offer.wait_minutes} min
              </p>
            )}
            <div className="border-l-2 border-brand-700 pl-3">
              <p className="font-semibold text-slate-900">{leg.train_code}</p>
              <p className="tabular-nums text-slate-800">
                {hhmm(leg.depart_at)} {stationLabel(leg.origin)} <span aria-hidden="true">→</span>
                <span className="sr-only"> to </span> {hhmm(leg.arrive_at)} {stationLabel(leg.destination)}
              </p>
              <p className="mt-1 text-slate-600">Calls at {stationPath(leg.path)}</p>
              <p className="mt-1 text-slate-600">
                {leg.remaining_seats === 0 ? 'Sold out' : `${leg.remaining_seats} seats left`} · {formatMoney(leg.fare)}
              </p>
            </div>
          </li>
        ))}
      </ol>

      <dl className="space-y-1 border-t border-slate-200 pt-3">
        <div className="flex justify-between gap-3">
          <dt className="text-slate-600">
            {passengers} × {formatMoney(offer.fare)}
          </dt>
          <dd className="text-base font-bold text-slate-900 tabular-nums">{formatMoney(total)}</dd>
        </div>
      </dl>

      {action &&
        (departed || soldOut ? (
          <p className="rounded-lg bg-slate-200 px-4 py-2.5 text-center font-semibold text-slate-700">
            {departed ? 'This train has departed' : 'This journey is sold out'}
          </p>
        ) : (
          <Link
            to={bookHref(offer)}
            className="tap flex items-center justify-center gap-1 rounded-lg bg-brand-700 px-4 font-semibold text-white hover:bg-brand-800"
          >
            Book this journey
            <ArrowRightIcon className="size-5" />
          </Link>
        ))}
    </div>
  )
}
