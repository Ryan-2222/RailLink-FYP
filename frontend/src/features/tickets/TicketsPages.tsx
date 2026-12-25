import { useQuery } from '@tanstack/react-query'
import { QRCodeSVG } from 'qrcode.react'
import { useEffect, useSyncExternalStore } from 'react'
import { Link, useParams } from 'react-router'
import { useSession } from '@/lib/auth'
import { durationMinutes, formatDuration, formatLongDate, formatDate, formatMoney, hhmm, todayIso } from '@/lib/format'
import { stationLabel } from '@/lib/stations'
import { DESKTOP, useMediaQuery, useOnline, usePageTitle } from '@/lib/hooks'
import { api } from '@/lib/api/endpoints'
import { ticketQuery, type BoardingPass } from '../../../../shared/src/tickets.ts'
import { Alert, Button, cx, Empty, LoadingList, PageHeader, Panel } from '@/components/ui'

/** List on the left, the open ticket on the right. Below the desktop width each is its own screen. */
const WORKSPACE = 'grid items-start gap-6 lg:grid-cols-[24rem_minmax(0,1fr)] print:block'

function subscribeVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}

export default function TicketsPage() {
  const { ticketId } = useParams()
  const session = useSession()
  const online = useOnline()
  const visible = useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible')
  const title = ticketId ? 'Boarding ticket' : 'My tickets'
  usePageTitle(title)

  if (!session || !visible) return null
  return (
    <>
      <div className="print:hidden">
        <PageHeader title={title} back={ticketId ? '/tickets' : undefined} />
      </div>
      {online ? (
        <LiveTickets key={`${session.userId}-${ticketId}`} userId={session.userId} ticketId={ticketId} />
      ) : (
        <Alert kind="warning" title="Connect to view tickets">Check your internet connection and try again.</Alert>
      )}
    </>
  )
}

function LiveTickets({ userId, ticketId }: { userId: number; ticketId?: string }) {
  const desktop = useMediaQuery(DESKTOP)
  const tickets = useQuery(ticketQuery(userId, api.bookings))
  if (tickets.isError) {
    return (
      <Alert kind="error" title="Tickets could not be loaded">
        <Button variant="ghost" onClick={() => void tickets.refetch()}>Try again</Button>
      </Alert>
    )
  }
  if (tickets.isPending || !tickets.isFetchedAfterMount) return <LoadingList label="Loading tickets" />

  const list = tickets.data
  const { upcoming, past } = split(list)
  const preview = desktop ? (upcoming[0] ?? past[0]) : undefined
  const selected = ticketId ? list.find((t) => t.ticketId === Number(ticketId)) : preview
  if (ticketId && !selected) {
    return <Alert kind="error" title="Ticket unavailable">Check your paid tickets in My orders.</Alert>
  }
  if (!list.length) {
    return (
      <Empty title="No paid tickets yet" action={<Link to="/" className="font-semibold text-brand-800 underline">Find a train</Link>}>
        Tickets appear here as soon as a booking is paid.
      </Empty>
    )
  }
  return (
    <div className={WORKSPACE}>
      {(desktop || !ticketId) && <TicketLists upcoming={upcoming} past={past} selectedId={selected?.ticketId} />}
      {selected && <TicketPass t={selected} />}
    </div>
  )
}

function split(list: BoardingPass[]) {
  const today = todayIso()
  return {
    upcoming: list.filter((t) => t.serviceDate >= today),
    past: list.filter((t) => t.serviceDate < today).reverse(),
  }
}

function TicketLists({
  upcoming,
  past,
  selectedId,
}: {
  upcoming: BoardingPass[]
  past: BoardingPass[]
  selectedId?: number
}) {
  return (
    <div className="space-y-4 print:hidden">
      {upcoming.length > 0 && <TicketGroup title="Upcoming" tickets={upcoming} selectedId={selectedId} />}
      {past.length > 0 && <TicketGroup title="Past" tickets={past} selectedId={selectedId} muted />}
    </div>
  )
}

function TicketGroup({
  title,
  tickets,
  selectedId,
  muted = false,
}: {
  title: string
  tickets: BoardingPass[]
  selectedId?: number
  muted?: boolean
}) {
  return (
    <Panel title={title} titleId={`group-${title}`} subtitle={`${tickets.length}`} bodyClassName="">
      <ul className="divide-y divide-slate-200">
        {tickets.map((t) => {
          const selected = t.ticketId === selectedId
          return (
            <li key={t.ticketId}>
              <Link
                to={`/tickets/${t.ticketId}`}
                aria-current={selected ? 'true' : undefined}
                className={cx(
                  'block border-l-4 px-4 py-3 hover:bg-slate-50',
                  selected ? 'border-brand-700 bg-brand-50 hover:bg-brand-50' : 'border-transparent',
                  muted && !selected && 'text-slate-600',
                )}
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className="font-semibold text-slate-900">
                    <span className="tabular-nums">{hhmm(t.departAt)}</span> {stationLabel(t.origin)}
                    <span className="sr-only"> to </span>
                    <span aria-hidden="true"> → </span>
                    <span className="tabular-nums">{hhmm(t.arriveAt)}</span> {stationLabel(t.destination)}
                  </span>
                  <span className="shrink-0 text-sm font-medium">Seat {t.seatNo}</span>
                </span>
                <span className="mt-0.5 flex items-baseline justify-between gap-3 text-sm text-slate-600">
                  <span>
                    {t.trainCode} · {formatDate(t.serviceDate)}
                  </span>
                  <span className="min-w-0 truncate">{t.passengerName}</span>
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

/** Keeps the screen on while a QR code is shown at the gate. */
function useWakeLock() {
  useEffect(() => {
    if (!('wakeLock' in navigator)) return
    let lock: WakeLockSentinel | null = null
    const acquire = () => {
      if (document.visibilityState !== 'visible') return
      navigator.wakeLock
        .request('screen')
        .then((l) => (lock = l))
        .catch(() => {})
    }
    acquire()
    document.addEventListener('visibilitychange', acquire)
    return () => {
      document.removeEventListener('visibilitychange', acquire)
      void lock?.release()
    }
  }, [])
}

/** The pass itself: a narrow card on a phone, a wide boarding pass on a desktop and on paper. */
function TicketPass({ t }: { t: BoardingPass }) {
  useWakeLock()
  const minutes = durationMinutes(t.departAt, t.arriveAt)
  return (
    <article
      aria-labelledby="ticket-route"
      className="mx-auto w-full max-w-sm overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:mx-0 lg:max-w-3xl print:max-w-none print:shadow-none"
    >
      <div className="bg-brand-800 px-5 py-4 text-white lg:px-6">
        <p className="text-sm text-brand-100">
          {t.trainCode} · {formatLongDate(t.serviceDate)}
        </p>
        <h2 id="ticket-route" className="mt-2 grid grid-cols-[1fr_auto_1fr] items-end gap-2 lg:max-w-xl">
          <span>
            <span className="block text-3xl font-bold tabular-nums">{hhmm(t.departAt)}</span>
            <span className="block text-sm">{stationLabel(t.origin)}</span>
          </span>
          <span className="pb-1 text-xs text-brand-100">
            <span className="sr-only">to, </span>
            {formatDuration(minutes)}
          </span>
          <span className="text-right">
            <span className="block text-3xl font-bold tabular-nums">{hhmm(t.arriveAt)}</span>
            <span className="block text-sm">{stationLabel(t.destination)}</span>
          </span>
        </h2>
      </div>

      <div className="lg:grid lg:grid-cols-[auto_minmax(0,1fr)]">
        <div className="flex flex-col items-center px-5 py-6 lg:px-6">
          <div className="rounded-lg bg-white p-3 ring-1 ring-slate-300">
            <QRCodeSVG
              value={t.qrPayload}
              size={232}
              level="M"
              marginSize={2}
              title={`Gate QR code for ${t.passengerName}, seat ${t.seatNo}, booking ${t.bookingRef}`}
              role="img"
            />
          </div>
          <p className="mt-3 max-w-64 text-center text-sm text-slate-700">
            Hold the code under the gate reader. Turn your screen brightness up.
          </p>
        </div>

        <dl className="grid grid-cols-2 content-center gap-x-4 gap-y-3 border-t border-dashed border-slate-300 px-5 py-4 text-sm lg:gap-y-6 lg:border-t-0 lg:border-l lg:px-6 lg:py-6">
          <div>
            <dt className="text-slate-600">Passenger</dt>
            <dd className="break-words font-semibold lg:text-base">{t.passengerName}</dd>
          </div>
          <div>
            <dt className="text-slate-600">Seat</dt>
            <dd className="text-lg font-bold lg:text-2xl">{t.seatNo}</dd>
          </div>
          <div>
            <dt className="text-slate-600">Booking</dt>
            <dd className="font-mono font-semibold lg:text-base">{t.bookingRef}</dd>
          </div>
          <div>
            <dt className="text-slate-600">Fare</dt>
            <dd className="font-semibold lg:text-base">{formatMoney(t.fare)}</dd>
          </div>
        </dl>
      </div>

      <div className="hidden justify-end bg-slate-100 px-5 py-2 lg:flex lg:px-6 print:hidden">
        <Button variant="ghost" size="sm" className="hidden lg:inline-flex print:hidden" onClick={() => window.print()}>
          Print
        </Button>
      </div>
    </article>
  )
}
