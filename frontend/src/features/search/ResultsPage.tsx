import { Link, useSearchParams } from 'react-router'
import type { Segment } from '@/lib/api/types'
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
import { useFavourites, useSearch, useStations, useToggleFavourite } from '@/lib/queries'
import { ArrowRightIcon, ChevronLeftIcon, StarIcon } from '@/components/icons'
import { Alert, Button, cx, Empty, LoadingList, PageHeader } from '@/components/ui'

export function ResultsPage() {
  const [params, setParams] = useSearchParams()
  const from = params.get('from') ?? ''
  const to = params.get('to') ?? ''
  const date = params.get('date') ?? todayIso()
  const highlight = params.get('train')
  const requested = Number(params.get('passengers'))
  const passengers = requested >= 1 && requested <= 5 ? requested : undefined
  const stations = useStations()
  const online = useOnline()
  const results = useSearch(from, to, date, passengers)

  const name = (code: string) => stations.data?.find((s) => s.code === code)?.name ?? code
  usePageTitle(`${name(from)} to ${name(to)}, ${formatDate(date)}`)

  const setDate = (next: string) => {
    const updated = new URLSearchParams(params)
    updated.set('date', next)
    updated.delete('train')
    setParams(updated, { replace: true })
  }
  const canGoBack = date > todayIso()

  return (
    <>
      <PageHeader
        back="/"
        title={`${name(from)} → ${name(to)}`}
        subtitle={passengers ? `${formatLongDate(date)} · ${passengers} passenger${passengers === 1 ? '' : 's'}` : formatLongDate(date)}
      />

      <nav aria-label="Change date" className="mb-4 flex items-center justify-between gap-2 rounded-xl bg-white p-1 ring-1 ring-slate-200">
        <Button variant="ghost" disabled={!canGoBack} onClick={() => setDate(addDays(date, -1))}>
          <ChevronLeftIcon className="size-5" />
          Previous day
        </Button>
        <span className="font-semibold">{formatDate(date)}</span>
        <Button variant="ghost" onClick={() => setDate(addDays(date, 1))}>
          Next day
          <ArrowRightIcon className="size-5" />
        </Button>
      </nav>

      <div aria-live="polite" className="mb-2 min-h-5 text-sm text-slate-600">
        {results.isSuccess &&
          (results.isFetching
            ? 'Updating…'
            : `${results.data.length} train${results.data.length === 1 ? '' : 's'} found${
                !online ? ` · saved ${new Date(results.dataUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''
              }`)}
      </div>

      {results.isPending ? (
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
      ) : results.data.length === 0 ? (
        <Empty
          title={passengers && passengers > 1 ? `No trains with ${passengers} free seats` : 'No trains on this date'}
        >
          {passengers
            ? 'Try fewer passengers, another day, or check that the train calls at both stations.'
            : 'Try another day, or check that the train calls at both stations.'}
        </Empty>
      ) : (
        <ul className="space-y-3">
          {results.data.map((segment) => (
            <TrainCard
              key={segment.schedule_id}
              segment={segment}
              from={from}
              to={to}
              highlighted={segment.train_code === highlight}
            />
          ))}
        </ul>
      )}
    </>
  )
}

function TrainCard({ segment, from, to, highlighted }: { segment: Segment; from: string; to: string; highlighted: boolean }) {
  const favourites = useFavourites()
  const toggle = useToggleFavourite()
  const key = favouriteKey(segment.train_code, from, to)
  const isFavourite = favourites.data?.some((f) => f.key === key) ?? false
  const minutes = durationMinutes(segment.depart_at, segment.arrive_at)
  const departed = Boolean(segment.depart_at && segment.depart_at.slice(0, 16) <= nowLocalStamp())
  const soldOut = segment.remaining_seats === 0
  const few = (segment.remaining_seats ?? 99) <= 5
  const headingId = `train-${segment.schedule_id}`
  const bookUrl = `/book/${segment.schedule_id}?${new URLSearchParams({
    board: String(segment.board_station_id),
    alight: String(segment.alight_station_id),
  })}`

  return (
    <li>
      <article
        aria-labelledby={headingId}
        className={cx('rounded-2xl bg-white p-4 shadow-sm ring-1', highlighted ? 'ring-2 ring-amber-500' : 'ring-slate-200')}
      >
        <div className="flex items-start justify-between gap-2">
          <h2 id={headingId} className="text-sm font-semibold text-slate-700">
            <span className="sr-only">Train </span>
            {segment.train_code}
            <span className="sr-only">
              , departs {hhmm(segment.depart_at)}, arrives {hhmm(segment.arrive_at)}, {spokenDuration(minutes)}
            </span>
          </h2>
          <button
            type="button"
            aria-pressed={isFavourite}
            onClick={() =>
              toggle.mutate({
                train: { id: 0, key, trainCode: segment.train_code, origin: from, destination: to },
                on: !isFavourite,
              })
            }
            className={cx(
              'tap -mt-2 -mr-2 inline-flex items-center justify-center rounded-full hover:bg-amber-50',
              isFavourite ? 'text-amber-600' : 'text-slate-500',
            )}
          >
            <StarIcon filled={isFavourite} />
            <span className="sr-only">Favourite {segment.train_code}</span>
          </button>
        </div>

        <div className="mt-1 grid grid-cols-[1fr_auto_1fr] items-center gap-2" aria-hidden="true">
          <div>
            <p className="text-2xl font-bold tabular-nums">{hhmm(segment.depart_at)}</p>
            <p className="truncate text-sm text-slate-700">{segment.origin}</p>
          </div>
          <div className="flex flex-col items-center text-xs text-slate-600">
            <span>{formatDuration(minutes)}</span>
            <span className="my-1 h-0.5 w-16 rounded bg-slate-400" />
          </div>
          <div className="text-right">
            <p className="text-2xl font-bold tabular-nums">{hhmm(segment.arrive_at)}</p>
            <p className="truncate text-sm text-slate-700">{segment.destination}</p>
          </div>
        </div>

        <details className="mt-2 text-sm text-slate-600">
          <summary className="cursor-pointer py-1 font-medium text-slate-700">Stops on this train</summary>
          <p className="mt-1">{segment.path.split(' - ').join(' → ')}</p>
        </details>

        <div className="mt-3 flex items-center justify-between gap-3 border-t border-slate-200 pt-3">
          <div>
            <p className="text-xl font-bold text-slate-900">{formatMoney(segment.fare)}</p>
            <p className={cx('text-sm', soldOut ? 'text-red-700' : few ? 'font-semibold text-amber-800' : 'text-slate-600')}>
              {soldOut ? 'Sold out' : `${segment.remaining_seats} seats left`}
            </p>
          </div>
          {departed || soldOut ? (
            <span className="rounded-xl bg-slate-200 px-4 py-2.5 font-semibold text-slate-700">
              {departed ? 'Departed' : 'Sold out'}
            </span>
          ) : (
            <Link
              to={bookUrl}
              aria-describedby={headingId}
              className="tap inline-flex items-center gap-1 rounded-xl bg-brand-700 px-5 py-2.5 font-semibold text-white hover:bg-brand-800"
            >
              Select
              <ArrowRightIcon className="size-5" />
            </Link>
          )}
        </div>
      </article>
    </li>
  )
}
