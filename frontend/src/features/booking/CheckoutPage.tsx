import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { ApiError, errorMessage, isOfflineError } from '@/lib/api/client'
import { api } from '@/lib/api/endpoints'
import type { Booking } from '@/lib/api/types'
import { useSession } from '@/lib/auth'
import { formatMoney } from '@/lib/format'
import { useMachine } from '@/lib/fsm'
import { holdStore, journeyFromTickets, useHold } from '@/lib/holds'
import { useOnline, usePageTitle } from '@/lib/hooks'
import { keys, useBookings } from '@/lib/queries'
import { toast } from '@/lib/toast'
import { CheckIcon, ShieldIcon } from '@/components/icons'
import { Alert, Button, Card, Dialog, LoadingList, PageHeader, SectionTitle } from '@/components/ui'
import { saveToWallet } from '@/features/tickets/walletSync'
import { HoldTimer } from './HoldTimer'
import { JourneySummary, Steps } from './JourneySummary'
import { checkoutMachine, initialCheckout } from './machines'

export function CheckoutPage() {
  const { ref = '' } = useParams()
  const bookings = useBookings()
  const booking = bookings.data?.find((b) => b.booking_ref === ref)
  usePageTitle('Pay for your booking')

  if (bookings.isPending) {
    return (
      <>
        <PageHeader title="Pay" />
        <LoadingList label="Loading booking" rows={2} />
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
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [mockReady, setMockReady] = useState(false)
  const payKind = useRef<'stripe' | 'mock'>('stripe')
  const returnStarted = useRef(false)
  const alreadyPaid = booking.status === 'paid'
  const gone = booking.status === 'cancelled' || hold?.state === 'expired'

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
      cancelling: (ctx, send) => {
        api
          .cancel(ctx.ref)
          .then(() => send({ type: 'CANCEL_OK' }))
          .catch((error: unknown) => send({ type: 'CANCEL_FAILED', message: errorMessage(error) }))
      },
      cancelled: () => {
        holdStore.remove(booking.booking_ref)
        refreshAfter()
        toast.success('Your hold was cancelled and the seats released.')
        navigate('/orders', { replace: true })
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
  useEffect(() => {
    if (hold?.state === 'expired' || booking.status === 'cancelled') send({ type: 'EXPIRE' })
  }, [hold?.state, booking.status, send])

  const { value, context } = state
  const busy = value === 'paying' || value === 'cancelling'

  if (value === 'paid') return <Paid booking={booking} />

  return (
    <>
      <PageHeader title="Review and pay" />
      <Steps current={3} />

      <div className="space-y-4">
        {value === 'expired' ? (
          <Alert kind="error" title="This hold has ended">
            The seats were released. <Link to="/" className="font-semibold underline">Search again</Link>
          </Alert>
        ) : (
          <HoldTimer expiresAt={hold?.expiresAt ?? Date.parse(booking.hold_expires_at ?? '')} />
        )}

        <JourneySummary journey={journeyFromTickets(booking.tickets)} />

        <Card>
          <SectionTitle>Passengers</SectionTitle>
          <ul className="divide-y divide-slate-200">
            {booking.tickets.map((t) => (
              <li key={t.id} className="flex justify-between gap-3 py-2">
                <span>
                  <span className="font-medium">{t.passenger_name}</span>
                  <span className="block text-sm text-slate-600">
                    {t.train_code} · {t.origin} → {t.destination}
                  </span>
                </span>
                <span className="text-right">
                  <span className="block font-semibold">Seat {t.seat_no}</span>
                  <span className="text-sm text-slate-600">{formatMoney(t.fare)}</span>
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex justify-between border-t border-slate-300 pt-3 text-lg font-bold">
            <span>Total</span>
            <span>{formatMoney(booking.total_fare)}</span>
          </div>
          <p className="mt-1 text-sm text-slate-600">Booking reference {booking.booking_ref}</p>
          {(booking.contact_email || booking.contact_phone) && (
            <p className="mt-1 text-sm text-slate-600">
              {[booking.contact_email, booking.contact_phone].filter(Boolean).join(' · ')}
            </p>
          )}
        </Card>

        {context.error && value !== 'expired' && <Alert kind="error">{context.error}</Alert>}

        {value !== 'expired' && (
          <Card>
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
              disabled={!online || value === 'cancelling'}
              onClick={() => {
                payKind.current = 'stripe'
                send({ type: 'PAY' })
              }}
            >
              {value === 'paying'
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
                disabled={!online || value === 'cancelling'}
                onClick={() => {
                  payKind.current = 'mock'
                  send({ type: 'PAY' })
                }}
              >
                {value === 'paying' ? 'Finishing test checkout…' : `Pay ${formatMoney(booking.total_fare)} with test checkout`}
              </Button>
            )}
            {!online && <p className="mt-2 text-sm text-slate-700">Connect to the internet to pay.</p>}
            <Button
              className="mt-2"
              variant="danger"
              block
              busy={value === 'cancelling'}
              disabled={value === 'paying'}
              onClick={() => setConfirmCancel(true)}
            >
              Cancel and release seats
            </Button>
          </Card>
        )}
      </div>

      <Dialog
        open={confirmCancel}
        title="Release these seats?"
        onClose={() => setConfirmCancel(false)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setConfirmCancel(false)} autoFocus>
              Keep my hold
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                setConfirmCancel(false)
                send({ type: 'CANCEL' })
              }}
            >
              Release seats
            </Button>
          </>
        }
      >
        <p>Other passengers will be able to book them straight away. You have not been charged.</p>
      </Dialog>
    </>
  )
}

function Paid({ booking }: { booking: Booking }) {
  const paidTickets = [...booking.tickets].sort((a, b) => a.id - b.id)
  const trip = journeyFromTickets(paidTickets)
  return (
    <>
      <PageHeader title="You’re booked" />
      <div className="space-y-4">
        <div role="status" className="flex items-start gap-3 rounded-2xl bg-green-50 p-4 ring-1 ring-green-300">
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
        <ul className="space-y-2">
          {paidTickets.map((t) => (
            <li key={t.id}>
              <Link
                to={`/tickets/${t.id}`}
                className="flex items-center justify-between rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200 hover:ring-brand-600"
              >
                <span>
                  <span className="font-semibold">{t.passenger_name}</span>
                  <span className="block text-sm text-slate-600">
                    Seat {t.seat_no} · {t.origin} → {t.destination}
                  </span>
                </span>
                <span className="font-semibold text-brand-800">Show QR</span>
              </Link>
            </li>
          ))}
        </ul>
        <Link
          to="/"
          className="tap flex items-center justify-center rounded-xl font-semibold text-brand-800 underline underline-offset-2"
        >
          Book another trip
        </Link>
      </div>
    </>
  )
}
