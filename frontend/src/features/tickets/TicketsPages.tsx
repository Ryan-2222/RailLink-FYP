import { useQuery } from '@tanstack/react-query'
import { QRCodeSVG } from 'qrcode.react'
import { useEffect } from 'react'
import { Link, useParams } from 'react-router'
import { authStore } from '@/lib/auth'
import { durationMinutes, formatDuration, formatLongDate, formatDate, formatMoney, hhmm, todayIso } from '@/lib/format'
import { stationLabel } from '@/lib/stations'
import { DESKTOP, useMediaQuery, useOnline, usePageTitle } from '@/lib/hooks'
import { useWallet } from '@/lib/queries'
import { wallet, type WalletTicket } from '@/lib/wallet'
import { OfflineIcon } from '@/components/icons'
import { Alert, Button, cx, Empty, LoadingList, PageHeader, Panel } from '@/components/ui'

/** List on the left, the open ticket on the right. Below the desktop width each is its own screen. */
const WORKSPACE = 'grid items-start gap-6 lg:grid-cols-[24rem_minmax(0,1fr)] print:block'

export function TicketsPage() {
  usePageTitle('My tickets')
  const tickets = useWallet()
  const owner = authStore.walletOwner()
  const desktop = useMediaQuery(DESKTOP)

  if (!owner) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="My tickets" />
        <Empty
          title="Sign in to see your tickets"
          action={
            <Link to="/login?next=/tickets" className="font-semibold text-brand-800 underline">
              Sign in
            </Link>
          }
        >
          Paid tickets are saved on this device so they open at the gate without a connection.
        </Empty>
      </div>
    )
  }

  const list = tickets.data ?? []
  const { upcoming, past } = split(list)
  const preview = desktop ? (upcoming[0] ?? past[0]) : undefined

  return (
    <>
      <div className="print:hidden">
        <PageHeader title="My tickets" subtitle={<OfflineNote />} />
      </div>
      {tickets.isPending ? (
        <LoadingList label="Opening saved tickets" />
      ) : list.length === 0 ? (
        <div className="mx-auto max-w-3xl">
          <Empty
            title="No tickets on this device yet"
            action={
              <Link to="/" className="font-semibold text-brand-800 underline">
                Find a train
              </Link>
            }
          >
            Tickets appear here as soon as a booking is paid.
          </Empty>
        </div>
      ) : (
        <div className={WORKSPACE}>
          <TicketLists upcoming={upcoming} past={past} selectedId={preview?.ticketId} />
          {preview && <TicketPass t={preview} />}
        </div>
      )}
    </>
  )
}

function split(list: WalletTicket[]) {
  const today = todayIso()
  return {
    upcoming: list.filter((t) => t.serviceDate >= today),
    past: list.filter((t) => t.serviceDate < today).reverse(),
  }
}

function OfflineNote() {
  return (
    <span className="inline-flex items-center gap-1">
      <OfflineIcon className="size-4" /> Saved on this device · works with no signal
    </span>
  )
}

function TicketLists({
  upcoming,
  past,
  selectedId,
}: {
  upcoming: WalletTicket[]
  past: WalletTicket[]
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
  tickets: WalletTicket[]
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
function useWakeLock(enabled: boolean) {
  useEffect(() => {
    if (!enabled || !('wakeLock' in navigator)) return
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
  }, [enabled])
}

export function TicketDetailPage() {
  const { ticketId } = useParams()
  const id = Number(ticketId)
  const online = useOnline()
  const owner = authStore.walletOwner()
  const desktop = useMediaQuery(DESKTOP)
  const all = useWallet()
  const ticket = useQuery({
    queryKey: ['wallet-ticket', id],
    queryFn: async () => (await wallet.get(id)) ?? null,
    networkMode: 'always',
    staleTime: Infinity,
  })
  const t = ticket.data && ticket.data.userId === owner?.userId ? ticket.data : null
  usePageTitle(t ? `Ticket ${t.trainCode} seat ${t.seatNo}` : 'Ticket')
  useWakeLock(Boolean(t))

  if (ticket.isPending) {
    return (
      <>
        <PageHeader title="Ticket" back="/tickets" />
        <LoadingList label="Opening ticket" rows={1} />
      </>
    )
  }
  if (!t) {
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="Ticket" back="/tickets" />
        <Alert kind="error" title="This ticket is not saved on this device">
          {online ? 'Open My orders to sync your paid tickets.' : 'Connect once to download it.'}
        </Alert>
      </div>
    )
  }

  const { upcoming, past } = split(all.data ?? [])

  return (
    <>
      <div className="print:hidden">
        <PageHeader title="Boarding ticket" back="/tickets" />
      </div>
      <div className={WORKSPACE}>
        {desktop && <TicketLists upcoming={upcoming} past={past} selectedId={t.ticketId} />}
        <TicketPass t={t} />
      </div>
    </>
  )
}

/** The pass itself: a narrow card on a phone, a wide boarding pass on a desktop and on paper. */
function TicketPass({ t }: { t: WalletTicket }) {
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

      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-100 px-5 py-2 lg:px-6">
        <p className="flex items-center gap-1 text-xs text-slate-700">
          <OfflineIcon className="size-4" />
          Saved {new Date(t.savedAt).toLocaleString()} · opens without a connection
        </p>
        <Button variant="ghost" size="sm" className="hidden lg:inline-flex print:hidden" onClick={() => window.print()}>
          Print
        </Button>
      </div>
    </article>
  )
}
