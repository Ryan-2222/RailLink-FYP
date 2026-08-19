import { Link } from 'react-router'
import type { Booking } from '@/lib/api/types'
import { errorMessage } from '@/lib/api/client'
import { formatDate, formatMoney, hhmm } from '@/lib/format'
import { useHold } from '@/lib/holds'
import { useOnline, usePageTitle } from '@/lib/hooks'
import { useBookings } from '@/lib/queries'
import { HoldTimer } from '@/features/booking/HoldTimer'
import { Alert, Button, Empty, LoadingList, PageHeader, SectionTitle, StatusChip } from '@/components/ui'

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
  const first = booking.tickets[0]
  const hold = useHold(booking.booking_ref)
  const headingId = `order-${booking.booking_ref}`

  return (
    <li>
      <article aria-labelledby={headingId} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 id={headingId} className="font-semibold">
              {first.origin} → {first.destination}
            </h3>
            <p className="text-sm text-slate-600">
              {first.train_code} · {formatDate(first.service_date)} · {hhmm(first.depart_at)}
            </p>
          </div>
          <StatusChip status={booking.status} />
        </div>
        <ul className="mt-2 text-sm text-slate-700">
          {[...booking.tickets].sort((a, b) => a.id - b.id).map((t) => (
            <li key={t.id}>
              {t.passenger_name} · seat {t.seat_no}
            </li>
          ))}
        </ul>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-200 pt-3">
          <div>
            <p className="font-bold">{formatMoney(booking.total_fare)}</p>
            <p className="font-mono text-xs text-slate-600">{booking.booking_ref}</p>
          </div>
          {booking.status === 'reserved' && (
            <div className="flex items-center gap-3">
              {hold?.state === 'active' && <HoldTimer expiresAt={hold.expiresAt} compact />}
              <Link
                to={`/checkout/${booking.booking_ref}`}
                aria-describedby={headingId}
                className="tap inline-flex items-center rounded-xl bg-brand-700 px-4 font-semibold text-white hover:bg-brand-800"
              >
                Pay or cancel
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
      </article>
    </li>
  )
}
