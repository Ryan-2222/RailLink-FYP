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
import { CheckIcon, ShieldIcon } from '@/components/icons'
import { Alert, Button, Card, LoadingList, PageHeader, SectionTitle } from '@/components/ui'
import { CancelHoldButton } from './CancelHoldButton'
import { HoldTimer } from './HoldTimer'
import { JourneySummary, Steps } from './JourneySummary'
import { checkoutMachine, initialCheckout } from '../../../../shared/src/booking.ts'

export function CheckoutPage() {
  const { ref = '' } = useParams()
  const restoring = useIsRestoring()
  const bookings = useBookings()
  const booking = bookings.data?.find((b) => b.booking_ref === ref)
  const refetchList = bookings.refetch
  usePageTitle('Pay for your booking')

  // Stripe (and the test stub) send the browser back with a full page load.
  // Wait for cache restoration, then fetch the booking from the server.
  useEffect(() => {
    if (restoring || booking) return
    void refetchList().catch(() => undefined)
  }, [booking, ref, restoring, refetchList])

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
  return <Checkout key={booking.booking_ref} booking={booking} />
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
  const [payMode, setPayMode] = useState<'stripe' | 'mock'>('stripe')
  const payKind = useRef<'stripe' | 'mock'>('stripe')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const returnStarted = useRef(false)
  const alreadyPaid = booking.status === 'paid'
  const expiresAt = bookingHoldExpiresAt(booking) ?? (hold?.state === 'active' ? hold.expiresAt : undefined)
  const now = useServerNow(booking.status === 'reserved')
  const timedOut = expiresAt !== undefined && expiresAt <= now
  const gone = booking.status === 'cancelled' || hold?.state === 'expired' || (expiresAt !== undefined && expiresAt <= serverClock.now())

  const refreshAfter = () => {
    void qc.invalidateQueries({ queryKey: ['bookings'] })
    void qc.invalidateQueries({ queryKey: ['journeys'] })
    for (const scheduleId of new Set(booking.tickets.map((t) => t.schedule_id))) {
      void qc.invalidateQueries({ queryKey: ['seats', scheduleId] })
    }
  }

  const [state, send] = useMachine(
    checkoutMachine,
    () => {
      const initial = initialCheckout(booking.booking_ref, gone, Boolean(sessionId))
      return alreadyPaid ? { ...initial, value: 'paid' as const } : initial
    },
    {
      paying: (ctx, send) => {
        const finish = async (paid: Booking) => {
          if (paid.booking_ref !== ctx.ref) throw new Error('Payment returned a different booking')
          if (paid.status !== 'paid') throw new Error('The payment was not accepted')
          qc.setQueryData<Booking[]>(keys.bookings(session.userId), (list) =>
            list?.map((b) => (b.booking_ref === paid.booking_ref ? paid : b)),
          )
          send({ type: 'PAY_OK' })
        }
        const fail = (error: unknown) => {
          if (!sessionId && error instanceof ApiError && error.status === 503 && error.code === 'mock_checkout_available') {
            setMockReady(true)
            send({
              type: 'PAY_FAILED',
              message: 'Stripe sandbox is not set up on this server. Use the test checkout to finish without a card.',
            })
            return
          }
          setMockReady(false)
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
            if (mounted.current) window.location.assign(url)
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

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        send({ type: 'PAY_FAILED', message: '' })
      }
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [send])

  const { value, context } = state
  const paying = value === 'paying'

  if (value === 'paid') {
    if (!online) return <Alert kind="warning" title="Payment complete">Reconnect to view your tickets.</Alert>
    return <Paid booking={booking} />
  }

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
          {context.error && <Alert kind="error">{context.error}</Alert>}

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
                busy={paying && payMode === 'stripe'}
                disabled={!online || cancelling || paying}
                onClick={() => {
                  payKind.current = 'stripe'
                  setPayMode('stripe')
                  send({ type: 'PAY' })
                }}
              >
                {paying && payMode === 'stripe'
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
                  busy={paying && payMode === 'mock'}
                  disabled={!online || cancelling || paying}
                  onClick={() => {
                    payKind.current = 'mock'
                    setPayMode('mock')
                    send({ type: 'PAY' })
                  }}
                >
                  {paying && payMode === 'mock' ? 'Finishing test checkout…' : `Pay ${formatMoney(booking.total_fare)} with test checkout`}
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
              Stay signed in and online to show your tickets at the gate.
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
