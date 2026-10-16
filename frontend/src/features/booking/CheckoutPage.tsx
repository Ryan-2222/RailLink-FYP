import { useIsRestoring, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { ApiError, errorMessage, isOfflineError } from '@/lib/api/client'
import { api } from '@/lib/api/endpoints'
import type { Booking } from '@/lib/api/types'
import { useSession } from '@/lib/auth'
import { formatMoney } from '@/lib/format'
import { useMachine } from '@/lib/fsm'
import { bookingHoldExpiresAt, holdStore, journeyFromTickets, useHold } from '@/lib/holds'
import { useOnline, usePageTitle, useServerNow } from '@/lib/hooks'
import { serverClock } from '@/lib/serverClock'
import { stationLabel } from '@/lib/stations'
import { keys, useBookings } from '@/lib/queries'
import { toast } from '@/lib/toast'
import { CheckIcon, ShieldIcon } from '@/components/icons'
import { Alert, Button, Card, LoadingList, PageHeader, SectionTitle } from '@/components/ui'
import { saveToWallet } from '@/features/tickets/walletSync'
import { CancelHoldButton } from './CancelHoldButton'
import { HoldTimer } from './HoldTimer'
import { JourneySummary, Steps } from './JourneySummary'
import { checkoutMachine, initialCheckout } from './machines'

export function CheckoutPage() {
  const { ref = '' } = useParams()
  const restoring = useIsRestoring()
  const bookings = useBookings()
  const booking = bookings.data?.find((b) => b.booking_ref === ref)
  const refetchList = useRef(bookings.refetch)
  refetchList.current = bookings.refetch
  usePageTitle('Pay for your booking')

  // Stripe (and the test stub) send the browser back with a full page load.
  // The order list on disk is whatever was saved before the tab left, and a
  // fresh cache does not refetch. Wait until that restore finishes, then ask
  // the server again before telling the passenger the booking is missing.
  useEffect(() => {
    if (restoring || booking) return
    void refetchList.current().catch(() => undefined)
  }, [booking, ref, restoring])

  const waiting =
    restoring ||
    bookings.isPending ||
    (!booking && (bookings.isFetching || !bookings.isFetchedAfterMount))
  if (waiting) {
    return (
      <>
        <PageHeader title="Pay" />
        <LoadingList label="Loading booking" rows={2} />
      </>
    )
  }
  if (!booking && bookings.isError) {
    return (
      <>
        <PageHeader title="Pay" back="/orders" />
        <Alert kind="error" title="Could not load this booking">
          {errorMessage(bookings.error)}
        </Alert>
      </>
    )
  }
  if (!booking) {
    return (
      <>
        <PageHeader title="Pay" back="/orders" />
        <Alert kind="error" title="Booking not found">
          It may belong to another account. <Link to="/orders" className="font-semibold underline">See your orders</Link>
        </Alert>
      </>
    )
  }
  return <Checkout booking={booking} />
}

function Checkout({ booking }: { booking: Booking }) {
  const session = useSession()!
  const qc = useQueryClient()
  const navigate = useNavigate()
  const online = useOnline()
  const hold = useHold(booking.booking_ref)
  const [params] = useSearchParams()
  const sessionId = params.get('session_id')
  const [mockReady, setMockReady] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const payKind = useRef<'stripe' | 'mock'>('stripe')
  const returnStarted = useRef(false)
  const alreadyPaid = booking.status === 'paid'
  const expiresAt = bookingHoldExpiresAt(booking) ?? (hold?.state === 'active' ? hold.expiresAt : undefined)
  const now = useServerNow(booking.status === 'reserved')
  const timedOut = expiresAt !== undefined && expiresAt <= now
  const gone = booking.status === 'cancelled' || hold?.state === 'expired' || (expiresAt !== undefined && expiresAt <= serverClock.now())

  const refreshAfter = () => {
    void qc.invalidateQueries({ queryKey: ['bookings'] })
    void qc.invalidateQueries({ queryKey: ['journeys'] })
    void qc.invalidateQueries({ queryKey: ['seats', booking.tickets[0]?.schedule_id] })
  }

  const [state, send] = useMachine(
    checkoutMachine,
    () => {
      const initial = initialCheckout(booking.booking_ref, gone)
      return alreadyPaid ? { ...initial, value: 'paid' as const } : initial
    },
    {
      paying: (ctx, send) => {
        const finish = async (paid: Booking) => {
          if (paid.status !== 'paid') throw new Error('The payment was not accepted')
          qc.setQueryData<Booking[]>(keys.bookings(session.userId), (list) =>
            list?.map((b) => (b.booking_ref === paid.booking_ref ? paid : b)),
          )
          try {
            await saveToWallet(qc, paid, session.userId)
          } catch {
            toast.info('Paid. Your tickets will be saved to this device once the connection recovers.')
          }
          send({ type: 'PAY_OK' })
        }
        const fail = (error: unknown) => {
          if (error instanceof ApiError && error.status === 503) {
            setMockReady(true)
            send({
              type: 'PAY_FAILED',
              message: 'Stripe sandbox is not set up on this server. Use the test checkout to finish without a card.',
            })
            return
          }
          const holdGone = error instanceof ApiError && (error.status === 409 || /hold ended|cancel/i.test(error.message))
          send({
            type: 'PAY_FAILED',
            holdGone,
            message: holdGone
              ? errorMessage(error)
              : isOfflineError(error)
                ? 'The connection dropped before payment was confirmed. Check your orders before trying again.'
                : errorMessage(error),
          })
        }
        if (sessionId) {
          api.confirmPayment(ctx.ref, sessionId).then(finish).catch(fail)
          return
        }
        if (payKind.current === 'mock') {
          api.payMock(ctx.ref).then(finish).catch(fail)
          return
        }
        api
          .startCheckout(ctx.ref, ctx.payKey)
          .then(({ url }) => {
            window.location.assign(url)
          })
          .catch(fail)
      },
      paid: () => {
        holdStore.remove(booking.booking_ref)
        refreshAfter()
      },
    },
  )

  // Stripe sends the browser back with the checkout session id.
  useEffect(() => {
    if (!sessionId || returnStarted.current || alreadyPaid) return
    returnStarted.current = true
    send({ type: 'PAY' })
  }, [sessionId, alreadyPaid, send])

  // The global watcher marks the hold expired at zero; mirror that here.
  // The same moment is hold_expires_at, so a booking with no local hold
  // still leaves the pay form when the server deadline passes.
  useEffect(() => {
    if (hold?.state === 'expired' || booking.status === 'cancelled' || timedOut) send({ type: 'EXPIRE' })
  }, [hold?.state, booking.status, timedOut, send])

  const { value, context } = state
  const paying = value === 'paying'

  if (value === 'paid') return <Paid booking={booking} />

  return (
    <>
      <PageHeader title="Review and pay" />
      <Steps current={3} />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          {value === 'expired' ? (
            <Alert kind="error" title="Hold expired">
              This hold has expired. The seats may be gone.{' '}
              <Link to="/" className="font-semibold underline">
                Search again
              </Link>
            </Alert>
          ) : (
            expiresAt !== undefined && <HoldTimer expiresAt={expiresAt} />
          )}

          <JourneySummary journey={journeyFromTickets(booking.tickets)} />

          <Card>
            <SectionTitle>Passengers</SectionTitle>
            <ul className="divide-y divide-slate-200">
              {booking.tickets.map((t) => (
                <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_7rem_6rem] sm:items-center">
                  <span className="min-w-0">
                    <span className="font-medium">{t.passenger_name}</span>
                    <span className="block text-sm text-slate-600">
                      {t.train_code} · {stationLabel(t.origin)} → {stationLabel(t.destination)}
                    </span>
                  </span>
                  <span className="text-right font-semibold sm:text-left">Seat {t.seat_no}</span>
                  <span className="col-start-2 text-right text-sm text-slate-600 tabular-nums sm:col-start-3 sm:text-base sm:text-slate-900">
                    {formatMoney(t.fare)}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex justify-between border-t border-slate-300 pt-3 text-lg font-bold">
              <span>Total</span>
              <span className="tabular-nums">{formatMoney(booking.total_fare)}</span>
            </div>
            <p className="mt-1 text-sm text-slate-600">Booking reference {booking.booking_ref}</p>
            {(booking.contact_email || booking.contact_phone) && (
              <p className="mt-1 text-sm text-slate-600">
                {[booking.contact_email, booking.contact_phone].filter(Boolean).join(' · ')}
              </p>
            )}
          </Card>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-24">
          {context.error && value !== 'expired' && <Alert kind="error">{context.error}</Alert>}

          {value !== 'expired' && (
            <Card>
              <div className="mb-4 hidden items-baseline justify-between border-b border-slate-200 pb-3 lg:flex">
                <span className="text-sm text-slate-600">Amount due</span>
                <span className="text-2xl font-bold tabular-nums">{formatMoney(booking.total_fare)}</span>
              </div>
              <div className="flex items-start gap-3">
                <ShieldIcon className="mt-0.5 shrink-0 text-brand-700" />
                <p className="text-sm text-slate-700">
                  Sandbox only. Stripe’s test page asks for a card. Use 4242 4242 4242 4242, any future date, and any
                  CVC. No real charge is made.
                </p>
              </div>
              <Button
                className="mt-4"
                block
                busy={value === 'paying' && !mockReady}
                disabled={!online || cancelling}
                onClick={() => {
                  payKind.current = 'stripe'
                  send({ type: 'PAY' })
                }}
              >
                {paying
                  ? sessionId
                    ? 'Confirming payment…'
                    : 'Opening Stripe…'
                  : `Pay ${formatMoney(booking.total_fare)}`}
              </Button>
              {mockReady && (
                <Button
                  className="mt-2"
                  block
                  variant="secondary"
                  busy={value === 'paying'}
                  disabled={!online || cancelling}
                  onClick={() => {
                    payKind.current = 'mock'
                    send({ type: 'PAY' })
                  }}
                >
                  {value === 'paying' ? 'Finishing test checkout…' : `Pay ${formatMoney(booking.total_fare)} with test checkout`}
                </Button>
              )}
              {!online && <p className="mt-2 text-sm text-slate-700">Connect to the internet to pay.</p>}
              <CancelHoldButton
                className="mt-2"
                block
                bookingRef={booking.booking_ref}
                disabled={paying}
                onBusyChange={setCancelling}
                onDone={() => navigate('/orders', { replace: true })}
              />
            </Card>
          )}
        </aside>
      </div>
    </>
  )
}

function Paid({ booking }: { booking: Booking }) {
  const paidTickets = [...booking.tickets].sort((a, b) => a.id - b.id)
  const trip = journeyFromTickets(paidTickets)
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="You’re booked" />
      <div className="space-y-4">
        <div role="status" className="flex items-start gap-3 rounded-lg bg-green-50 p-4 ring-1 ring-green-300">
          <span className="rounded-full bg-green-700 p-1.5 text-white">
            <CheckIcon />
          </span>
          <div>
            <p className="font-semibold text-green-900">Payment complete · {booking.booking_ref}</p>
            <p className="text-sm text-green-900">
              Your tickets are saved on this device and open without a connection at the gate.
              {trip.interchange ? ` Change at ${trip.interchange}. Each train has its own QR code.` : ''}
            </p>
          </div>
        </div>
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 bg-white">
          {paidTickets.map((t) => (
            <li key={t.id}>
              <Link
                to={`/tickets/${t.id}`}
                className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50"
              >
                <span>
                  <span className="font-semibold">{t.passenger_name}</span>
                  <span className="block text-sm text-slate-600">
                    Seat {t.seat_no} · {stationLabel(t.origin)} → {stationLabel(t.destination)}
                  </span>
                </span>
                <span className="font-semibold text-brand-800">Show QR</span>
              </Link>
            </li>
          ))}
        </ul>
        <Link
          to="/"
          className="tap flex items-center justify-center rounded-lg font-semibold text-brand-800 underline underline-offset-2"
        >
          Book another trip
        </Link>
      </div>
    </div>
  )
}
