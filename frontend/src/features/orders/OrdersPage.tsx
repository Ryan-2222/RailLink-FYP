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
import { Alert, Button, Dialog, Empty, LoadingList, PageHeader, SectionTitle, StatusChip } from '@/components/ui'

export function OrdersPage() {
  usePageTitle('My orders')
  const bookings = useBookings()
  const online = useOnline()

  const list = bookings.data ?? []
  const groups = [
    { id: 'reserved', title: 'Waiting for payment', items: list.filter((b) => b.status === 'reserved') },
    { id: 'paid', title: 'Paid', items: list.filter((b) => b.status === 'paid' || b.status === 'mixed') },
    { id: 'used', title: 'Checked in', items: list.filter((b) => b.status === 'used') },
    { id: 'cancelled', title: 'Cancelled or expired', items: list.filter((b) => b.status === 'cancelled') },
  ].filter((g) => g.items.length)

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
        <Empty
          title="No orders yet"
          action={
            <Link to="/" className="font-semibold text-brand-800 underline">
              Search trains
            </Link>
          }
        />
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.id} aria-labelledby={`orders-${g.id}`}>
              <SectionTitle id={`orders-${g.id}`}>{g.title}</SectionTitle>
              <ul className="space-y-3">
                {g.items.map((b) => (
                  <OrderCard key={b.booking_ref} booking={b} />
                ))}
              </ul>
            </section>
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
      <article aria-labelledby={headingId} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 id={headingId} className="font-semibold">
              {stationLabel(trip.origin)} → {stationLabel(trip.destination)}
            </h3>
            <p className="text-sm text-slate-600">
              {trip.trainCode} · {formatDate(first.service_date)} · {hhmm(trip.departAt)}
              {trip.interchange ? ` · change at ${trip.interchange}` : ''}
            </p>
            {contact && <p className="text-sm text-slate-600">{contact}</p>}
          </div>
          <StatusChip status={booking.status} />
        </div>
        <ul className="mt-2 text-sm text-slate-700">
          {[...booking.tickets].sort((a, b) => a.id - b.id).map((t) => (
            <li key={t.id}>
              {t.passenger_name} · {t.train_code} seat {t.seat_no}
            </li>
          ))}
        </ul>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
          <div>
            <p className="font-bold">{formatMoney(booking.total_fare)}</p>
            <p className="font-mono text-xs text-slate-600">{booking.booking_ref}</p>
          </div>
          {booking.status === 'reserved' && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {expiresAt !== null && <HoldTimer expiresAt={expiresAt} compact />}
              <CancelHoldButton bookingRef={booking.booking_ref} />
              <Link
                to={`/checkout/${booking.booking_ref}`}
                aria-describedby={headingId}
                className="tap inline-flex items-center rounded-xl bg-brand-700 px-4 font-semibold text-white hover:bg-brand-800"
              >
                Pay
              </Link>
            </div>
          )}
          {booking.status === 'paid' && (
            <Link
              to={booking.tickets.length > 1 ? '/tickets' : `/tickets/${first.id}`}
              aria-describedby={headingId}
              className="tap inline-flex items-center rounded-xl px-4 font-semibold text-brand-800 ring-1 ring-slate-400 hover:bg-slate-50"
            >
              {booking.tickets.length > 1 ? 'Show tickets' : 'Show ticket'}
            </Link>
          )}
        </div>
        {booking.refund_amount != null && (
          <p className="mt-2 text-sm text-slate-700">
            Refunded {formatMoney(booking.refund_amount)}
            {booking.refund_id ? ` · ${booking.refund_id}` : ''}
          </p>
        )}
        {refundable && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-700">
              Cancelling now refunds {formatMoney(booking.refund_available ?? 0)}
              {booking.refund_percent != null ? ` (${booking.refund_percent}%)` : ''}.
            </p>
            <Button variant="danger" onClick={() => setConfirmRefund(true)}>
              Cancel and refund
            </Button>
          </div>
        )}
        {booking.status === 'paid' && booking.refund_unavailable_reason && (
          <p className="mt-2 text-sm text-slate-600">{booking.refund_unavailable_reason}</p>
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
