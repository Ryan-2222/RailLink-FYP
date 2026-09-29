import { useQuery } from '@tanstack/react-query'
import { QRCodeSVG } from 'qrcode.react'
import { useEffect } from 'react'
import { Link, useParams } from 'react-router'
import { authStore } from '@/lib/auth'
import { durationMinutes, formatDuration, formatLongDate, formatDate, formatMoney, hhmm, todayIso } from '@/lib/format'
import { stationLabel } from '@/lib/stations'
import { useOnline, usePageTitle } from '@/lib/hooks'
import { useWallet } from '@/lib/queries'
import { wallet, type WalletTicket } from '@/lib/wallet'
import { ArrowRightIcon, OfflineIcon } from '@/components/icons'
import { Alert, Empty, LoadingList, PageHeader, SectionTitle } from '@/components/ui'

export function TicketsPage() {
  usePageTitle('My tickets')
  const tickets = useWallet()
  const owner = authStore.walletOwner()
  const today = todayIso()

  if (!owner) {
    return (
      <>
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
      </>
    )
  }

  const list = tickets.data ?? []
  const upcoming = list.filter((t) => t.serviceDate >= today)
  const past = list.filter((t) => t.serviceDate < today).reverse()

  return (
    <>
      <PageHeader title="My tickets" subtitle={<OfflineNote />} />
      {tickets.isPending ? (
        <LoadingList label="Opening saved tickets" />
      ) : list.length === 0 ? (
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
      ) : (
        <div className="space-y-6">
          {upcoming.length > 0 && <TicketGroup title="Upcoming" tickets={upcoming} />}
          {past.length > 0 && <TicketGroup title="Past" tickets={past} muted />}
        </div>
      )}
    </>
  )
}

function OfflineNote() {
  return (
    <span className="inline-flex items-center gap-1">
      <OfflineIcon className="size-4" /> Saved on this device · works with no signal
    </span>
  )
}

function TicketGroup({ title, tickets, muted = false }: { title: string; tickets: WalletTicket[]; muted?: boolean }) {
  const id = `group-${title}`
  return (
    <section aria-labelledby={id}>
      <SectionTitle id={id}>{title}</SectionTitle>
      <ul className="space-y-3">
        {tickets.map((t) => (
          <li key={t.ticketId}>
            <Link
              to={`/tickets/${t.ticketId}`}
              className={`block rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 hover:ring-brand-600 ${muted ? 'opacity-80' : ''}`}
            >
              <div className="flex items-center justify-between text-sm text-slate-600">
                <span>
                  {t.trainCode} · {formatDate(t.serviceDate)}
                </span>
                <span>Seat {t.seatNo}</span>
              </div>
              <div className="mt-1 flex items-center gap-2 text-lg font-semibold">
                <span>
                  {hhmm(t.departAt)} {stationLabel(t.origin)}
                </span>
                <ArrowRightIcon className="size-5 text-slate-500" />
                <span className="sr-only">to</span>
                <span>
                  {hhmm(t.arriveAt)} {stationLabel(t.destination)}
                </span>
              </div>
              <p className="mt-1 text-sm text-slate-700">{t.passengerName}</p>
            </Link>
          </li>
        ))}
      </ul>
    </section>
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
      <>
        <PageHeader title="Ticket" back="/tickets" />
        <Alert kind="error" title="This ticket is not saved on this device">
          {online ? 'Open My orders to sync your paid tickets.' : 'Connect once to download it.'}
        </Alert>
      </>
    )
  }

  const minutes = durationMinutes(t.departAt, t.arriveAt)

  return (
    <>
      <PageHeader title="Boarding ticket" back="/tickets" />
      <article aria-labelledby="ticket-route" className="mx-auto max-w-sm overflow-hidden rounded-3xl bg-white shadow-md ring-1 ring-slate-200">
        <div className="bg-brand-800 px-5 py-4 text-white">
          <p className="text-sm text-brand-100">
            {t.trainCode} · {formatLongDate(t.serviceDate)}
          </p>
          <h2 id="ticket-route" className="mt-2 grid grid-cols-[1fr_auto_1fr] items-end gap-2">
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

        <div className="flex flex-col items-center px-5 py-6">
          <div className="rounded-2xl bg-white p-3 ring-1 ring-slate-300">
            <QRCodeSVG
              value={t.qrPayload}
              size={232}
              level="M"
              marginSize={2}
              title={`Gate QR code for ${t.passengerName}, seat ${t.seatNo}, booking ${t.bookingRef}`}
              role="img"
            />
          </div>
          <p className="mt-3 text-center text-sm text-slate-700">Hold the code under the gate reader. Turn your screen brightness up.</p>
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-dashed border-slate-300 px-5 py-4 text-sm">
          <div>
            <dt className="text-slate-600">Passenger</dt>
            <dd className="font-semibold">{t.passengerName}</dd>
          </div>
          <div>
            <dt className="text-slate-600">Seat</dt>
            <dd className="text-lg font-bold">{t.seatNo}</dd>
          </div>
          <div>
            <dt className="text-slate-600">Booking</dt>
            <dd className="font-mono font-semibold">{t.bookingRef}</dd>
          </div>
          <div>
            <dt className="text-slate-600">Fare</dt>
            <dd className="font-semibold">{formatMoney(t.fare)}</dd>
          </div>
        </dl>
        <p className="flex items-center gap-1 bg-slate-100 px-5 py-2 text-xs text-slate-700">
          <OfflineIcon className="size-4" />
          Saved {new Date(t.savedAt).toLocaleString()} · opens without a connection
        </p>
      </article>
    </>
  )
}
