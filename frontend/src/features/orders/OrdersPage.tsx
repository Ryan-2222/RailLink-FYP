import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { api } from '@/lib/api/endpoints'
import type { Booking } from '@/lib/api/types'
import { errorMessage } from '@/lib/api/client'
import { useSession } from '@/lib/auth'
import { formatDate, formatMoney, hhmm } from '@/lib/format'
import { bookingHoldExpiresAt, journeyFromTickets, useHold } from '@/lib/holds'
import { stationLabel } from '@/lib/stations'
import { useOnline, usePageTitle } from '@/lib/hooks'
import { CancelHoldButton } from '@/features/booking/CancelHoldButton'
import { keys, useBookings } from '@/lib/queries'
import { toast } from '@/lib/toast'
import { HoldTimer } from '@/features/booking/HoldTimer'
import { Alert, Button, cx, Dialog, Empty, LoadingList, PageHeader, Panel, StatusChip } from '@/components/ui'

/** One order is one row at the desktop width. The column header above the rows uses the same tracks. */
const ROW_GRID =
  'lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_7rem_8.5rem_minmax(11rem,auto)] lg:items-start lg:gap-x-4'

export function OrdersPage() {
  usePageTitle('My orders')
  const bookings = useBookings()
  const online = useOnline()
  const [filter, setFilter] = useState('all')

  const list = bookings.data ?? []
  const groups = [
    { id: 'reserved', title: 'Waiting for payment', items: list.filter((b) => b.status === 'reserved') },
    { id: 'paid', title: 'Paid', items: list.filter((b) => b.status === 'paid' || b.status === 'mixed') },
    { id: 'used', title: 'Checked in', items: list.filter((b) => b.status === 'used') },
    { id: 'cancelled', title: 'Cancelled or expired', items: list.filter((b) => b.status === 'cancelled') },
  ].filter((g) => g.items.length)
  const active = groups.some((g) => g.id === filter) ? filter : 'all'
  const shown = active === 'all' ? groups : groups.filter((g) => g.id === active)

  return (
    <>
      <PageHeader
        title="My orders"
        subtitle={
          bookings.isSuccess && !online
            ? `Offline · last updated ${new Date(bookings.dataUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
            : undefined
        }
        action={
          <Button variant="ghost" busy={bookings.isFetching && online} disabled={!online} onClick={() => bookings.refetch()}>
            Refresh
          </Button>
        }
      />
      {bookings.isPending ? (
        <LoadingList label="Loading orders" />
      ) : bookings.isError && !bookings.data ? (
        <Alert kind="error" title="Orders could not be loaded">
          {errorMessage(bookings.error)}
        </Alert>
      ) : list.length === 0 ? (
        <div className="mx-auto max-w-3xl">
          <Empty
            title="No orders yet"
            action={
              <Link to="/" className="font-semibold text-brand-800 underline">
                Search trains
              </Link>
            }
          />
        </div>
      ) : (
        <div className="space-y-4">
          {groups.length > 1 && (
            <div role="group" aria-label="Show orders" className="flex flex-wrap gap-2">
              {[{ id: 'all', title: 'All', items: list }, ...groups].map((g) => (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={active === g.id}
                  onClick={() => setFilter(g.id)}
                  className={cx(
                    'inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 text-sm font-medium pointer-fine:min-h-9',
                    active === g.id
                      ? 'border-brand-700 bg-brand-50 text-brand-900'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50',
                  )}
                >
                  <span>{g.title}</span>
                  <span className="text-slate-600 tabular-nums">{g.items.length}</span>
                </button>
              ))}
            </div>
          )}
          {shown.map((g) => (
            <Panel key={g.id} title={g.title} titleId={`orders-${g.id}`} bodyClassName="">
              <div
                aria-hidden="true"
                className={cx(
                  'hidden border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold tracking-wide text-slate-600 uppercase lg:grid',
                  ROW_GRID,
                )}
              >
                <span>Journey</span>
                <span>Passengers and seats</span>
                <span>Status</span>
                <span>Total</span>
                <span className="text-right">Actions</span>
              </div>
              <ul className="divide-y divide-slate-200">
                {g.items.map((b) => (
                  <OrderCard key={b.booking_ref} booking={b} />
                ))}
              </ul>
            </Panel>
          ))}
        </div>
      )}
    </>
  )
}

function OrderCard({ booking }: { booking: Booking }) {
  const session = useSession()!
  const qc = useQueryClient()
  const first = booking.tickets[0]
  const trip = journeyFromTickets(booking.tickets)
  const hold = useHold(booking.booking_ref)
  const expiresAt =
    bookingHoldExpiresAt(booking) ?? (booking.status === 'reserved' && hold?.state === 'active' ? hold.expiresAt : null)
  const headingId = `order-${booking.booking_ref}`
  const [confirmRefund, setConfirmRefund] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refundable = booking.status === 'paid' && booking.refund_available != null
  const contact = [booking.contact_email, booking.contact_phone].filter(Boolean).join(' · ')

  const requestRefund = () => {
    setBusy(true)
    setError(null)
    api
      .cancel(booking.booking_ref)
      .then((updated) => {
        qc.setQueryData<Booking[]>(keys.bookings(session.userId), (list) =>
          list?.map((item) => (item.booking_ref === updated.booking_ref ? updated : item)),
        )
        void qc.invalidateQueries({ queryKey: ['search'] })
        void qc.invalidateQueries({ queryKey: ['seats'] })
        setConfirmRefund(false)
        toast.success(
          updated.refund_amount != null ? `Refunded ${formatMoney(updated.refund_amount)}` : 'Booking cancelled',
        )
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false))
  }

  return (
    <li>
      <article
        aria-labelledby={headingId}
        className={cx('grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 px-4 py-3 lg:gap-y-1', ROW_GRID)}
      >
        <div className="min-w-0">
          <h3 id={headingId} className="font-semibold">
            {stationLabel(trip.origin)} → {stationLabel(trip.destination)}
          </h3>
          <p className="text-sm text-slate-600">
            {trip.trainCode} · {formatDate(first.service_date)} · {hhmm(trip.departAt)}
            {trip.interchange ? ` · change at ${trip.interchange}` : ''}
          </p>
          {contact && <p className="break-words text-sm text-slate-600">{contact}</p>}
        </div>
        <div className="col-start-2 row-start-1 lg:col-start-3">
          <StatusChip status={booking.status} />
        </div>
        <ul className="col-span-2 text-sm text-slate-700 lg:col-span-1 lg:col-start-2 lg:row-start-1">
          {[...booking.tickets].sort((a, b) => a.id - b.id).map((t) => (
            <li key={t.id}>
              {t.passenger_name} · {t.train_code} seat {t.seat_no}
            </li>
          ))}
        </ul>
        {/* Below the desktop width the total and the actions share one line; at it they are two columns. */}
        <div className="col-span-2 mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 lg:contents">
          <div className="lg:col-start-4 lg:row-start-1">
            <p className="font-bold tabular-nums">{formatMoney(booking.total_fare)}</p>
            <p className="font-mono text-xs text-slate-600">{booking.booking_ref}</p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 empty:hidden lg:col-start-5 lg:row-start-1">
            {booking.status === 'reserved' && (
              <>
                {expiresAt !== null && <HoldTimer expiresAt={expiresAt} compact />}
                <CancelHoldButton bookingRef={booking.booking_ref} />
                <Link
                  to={`/checkout/${booking.booking_ref}`}
                  aria-describedby={headingId}
                  className="tap inline-flex items-center rounded-lg bg-brand-700 px-4 font-semibold text-white hover:bg-brand-800"
                >
                  Pay
                </Link>
              </>
            )}
            {booking.status === 'paid' && (
              <Link
                to={booking.tickets.length > 1 ? '/tickets' : `/tickets/${first.id}`}
                aria-describedby={headingId}
                className="tap inline-flex items-center rounded-lg px-4 font-semibold text-brand-800 ring-1 ring-slate-400 hover:bg-slate-50"
              >
                {booking.tickets.length > 1 ? 'Show tickets' : 'Show ticket'}
              </Link>
            )}
          </div>
        </div>
        {booking.refund_amount != null && (
          <p className="col-span-full text-sm text-slate-700">
            Refunded {formatMoney(booking.refund_amount)}
            {booking.refund_id ? ` · ${booking.refund_id}` : ''}
          </p>
        )}
        {refundable && (
          <div className="col-span-full flex flex-wrap items-center justify-between gap-2 lg:mt-1 lg:rounded-lg lg:bg-slate-50 lg:px-3 lg:py-2">
            <p className="text-sm text-slate-700">
              Cancelling now refunds {formatMoney(booking.refund_available ?? 0)}
              {booking.refund_percent != null ? ` (${booking.refund_percent}%)` : ''}.
            </p>
            <Button variant="danger" size="sm" onClick={() => setConfirmRefund(true)}>
              Cancel and refund
            </Button>
          </div>
        )}
        {booking.status === 'paid' && booking.refund_unavailable_reason && (
          <p className="col-span-full text-sm text-slate-600">{booking.refund_unavailable_reason}</p>
        )}
      </article>
      <Dialog
        open={confirmRefund}
        role="alertdialog"
        title="Cancel and refund this booking?"
        onClose={() => {
          if (!busy) setConfirmRefund(false)
        }}
        actions={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirmRefund(false)}>
              Keep my booking
            </Button>
            <Button variant="danger" busy={busy} onClick={requestRefund}>
              Confirm refund
            </Button>
          </>
        }
      >
        <p>
          You will receive {formatMoney(booking.refund_available ?? 0)} back. The seats on this part of the journey
          will be released.
        </p>
        {error && <p className="mt-2 text-sm font-medium text-red-700">{error}</p>}
      </Dialog>
    </li>
  )
}
