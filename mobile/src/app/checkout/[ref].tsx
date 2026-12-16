import { useEffect, useRef, useState } from 'react'
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native'
import * as WebBrowser from 'expo-web-browser'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { HoldTimer } from '@/components/HoldTimer'
import { TripSummary } from '@/components/TripSummary'
import { Alert, Button, Card, ConfirmDialog, Loading } from '@/components/ui'
import { ApiError, api, errorMessage } from '@/lib/api'
import { authSessionPrefix } from '@/lib/checkoutRedirect'
import { currentCheckoutRedirect } from '@/lib/checkoutRedirectNative'
import { checkoutSessions } from '@/lib/checkoutSessions'
import { useSession } from '@/lib/auth'
import { useMachine } from '@/lib/fsm'
import { holdStore, useHolds } from '@/lib/holds'
import { useOnline } from '@/lib/online'
import { one } from '@/lib/params'
import {
  adoptPaidBooking,
  readPaymentFailure,
  planThisCheckout,
  settleBooking,
  startCheckoutAndRemember,
} from '@/lib/paymentClient'
import { classifyFailure, failureCopy } from '@/lib/paymentRecovery'
import { useBookings } from '@/lib/queries'
import { keys, queryClient } from '@/lib/queryClient'
import { tripFromTickets } from '@/lib/journeys'
import { stationLabel } from '@/lib/stations'
import { checkoutMachine, formatMoney, initialCheckout, journeyOf, parseCheckoutReturn, parseServerInstant, returnBaseFrom, type Booking } from '@/lib/rail'
import { colors } from '@/lib/theme'

WebBrowser.maybeCompleteAuthSession()

/** "Released" is shown only after this visit's unpaid hold is cancelled. A refund message stays. */
function holdEndedCopy(status: string, error: string | null): string {
  if (error && /refund/i.test(error)) return error
  if (status === 'cancelled') return 'The seats were released.'
  if (error) return error
  return 'The seats may be gone.'
}

export default function CheckoutScreen() {
  const params = useLocalSearchParams<{ ref?: string; session_id?: string }>()
  const ref = one(params.ref)
  const sessionId = one(params.session_id)
  const session = useSession()
  const bookings = useBookings()
  const booking = bookings.data?.find((item) => item.booking_ref === ref)
  const refetchBookings = bookings.refetch
  const next = sessionId ? `/checkout/${ref}?session_id=${encodeURIComponent(sessionId)}` : `/checkout/${ref}`

  useEffect(() => {
    if (!session || booking) return
    void refetchBookings().catch(() => undefined)
  }, [booking, ref, session, refetchBookings])

  if (!session) {
    return <RedirectToLogin next={next} />
  }
  if (bookings.isPending || (!booking && (bookings.isFetching || !bookings.isFetchedAfterMount))) {
    return <Loading label="Loading booking" />
  }
  if (!booking && bookings.isError) {
    return (
      <View style={styles.page}>
        <Alert title="Could not load this booking">{errorMessage(bookings.error)}</Alert>
      </View>
    )
  }
  if (!booking) {
    return (
      <View style={styles.page}>
        <Alert title="Booking not found">It may belong to another account, or the hold already ended.</Alert>
      </View>
    )
  }
  return <Checkout key={ref} booking={booking} sessionId={sessionId} userId={session.userId} />
}

function RedirectToLogin({ next }: { next: string }) {
  const router = useRouter()
  useEffect(() => {
    router.replace({ pathname: '/login', params: { next } })
  }, [router, next])
  return <Loading label="Sign in to continue" />
}

function Checkout({ booking, sessionId, userId }: { booking: Booking; sessionId: string; userId: number }) {
  const router = useRouter()
  const online = useOnline()
  const holds = useHolds()
  const hold = holds.find((item) => item.ref === booking.booking_ref)
  const [askCancel, setAskCancel] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [settling, setSettling] = useState(false)
  const started = useRef(false)
  const alreadyPaid = booking.status === 'paid'
  const gone = booking.status === 'cancelled' || hold?.state === 'expired'

  useEffect(() => {
    if (booking.status !== 'paid') return
    holdStore.remove(booking.booking_ref)
  }, [booking])

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['bookings'] })
    void queryClient.invalidateQueries({ queryKey: keys.searchRoot })
    void queryClient.invalidateQueries({ queryKey: ['seats'] })
  }

  const [state, send] = useMachine(
    checkoutMachine,
    () => {
      const initial = initialCheckout(booking.booking_ref, gone, Boolean(sessionId))
      return alreadyPaid ? { ...initial, value: 'paid' as const } : initial
    },
    {
      paying: (ctx, send) => {
        // The machine keeps one payKey for the life of this screen. Stripe also
        // stamps expires_at, so sending that key again is not a safe retry.
        void ctx.payKey
        const finish = (paid: Booking) => {
          if (!adoptPaidBooking(paid, userId)) {
            send({ type: 'PAY_FAILED', message: 'The payment was not accepted' })
            return
          }
          refresh()
          send({ type: 'PAY_OK' })
        }
        const fail = (error: unknown) => {
          const failure = readPaymentFailure(error)
          const kind = classifyFailure(failure)
          if (kind === 'refunded' || kind === 'mismatch' || ('message' in failure && /already paid/i.test(failure.message))) {
            void queryClient.invalidateQueries({ queryKey: ['bookings'] })
          }
          send({
            type: 'PAY_FAILED',
            holdGone: kind === 'refunded' || kind === 'mismatch',
            message: failureCopy(failure, { checkoutStarted: checkoutSessions.started(booking.booking_ref) }),
          })
        }
        const settle = async (known: string | null) => {
          const outcome = await settleBooking(booking.booking_ref, known)
          if (outcome.type === 'paid') {
            finish(outcome.booking)
            return
          }
          if (outcome.type === 'refunded') void queryClient.invalidateQueries({ queryKey: ['bookings'] })
          send({
            type: 'PAY_FAILED',
            holdGone: outcome.type === 'refunded',
            message:
              outcome.type === 'cancel'
                ? 'Stripe has no succeeded payment for this booking yet.'
                : outcome.copy,
          })
        }
        if (sessionId) {
          void checkoutSessions
            .remember(booking.booking_ref, userId, sessionId)
            .then(() => settle(sessionId))
            .catch(fail)
          return
        }
        const bookingRef = booking.booking_ref
        const redirect = currentCheckoutRedirect()
        const returnBase = returnBaseFrom(redirect)
        // Android compares the whole return URL to this string. Expo Go's
        // exp:// URL is already that prefix. An empty-host raillink base is not.
        const sessionPrefix = Platform.OS === 'android' ? authSessionPrefix(redirect, bookingRef) : redirect
        void (async () => {
          try {
            const plan = planThisCheckout(bookingRef, returnBase)
            let url: string
            let knownSession: string | null
            if (plan.type === 'reopen') {
              url = plan.url
              knownSession = plan.sessionId
            } else {
              const startedCheckout = await startCheckoutAndRemember(bookingRef, userId, plan.key, returnBase)
              knownSession = startedCheckout.session_id ?? null
              url = startedCheckout.url
              await checkoutSessions.saveCheckout(bookingRef, userId, {
                ref: bookingRef,
                returnBase,
                key: plan.key,
                url,
                sessionId: knownSession,
              })
            }
            if (Platform.OS === 'web') {
              window.location.assign(url)
              return
            }
            await WebBrowser.coolDownAsync().catch(() => undefined)
            const result = await WebBrowser.openAuthSessionAsync(url, sessionPrefix)
            let returned: string | null = null
            if (result.type === 'success') {
              returned = parseCheckoutReturn(result.url)?.sessionId ?? null
              if (returned) await checkoutSessions.remember(bookingRef, userId, returned)
            }
            const known = returned || knownSession || checkoutSessions.lookup(bookingRef) || null
            await settle(typeof known === 'string' ? known : null)
          } catch (error) {
            fail(error)
          }
        })()
      },
      cancelling: (ctx, send) => {
        api
          .cancel(ctx.ref, { unpaidOnly: true })
          .then((cancelled) => {
            queryClient.setQueryData<Booking[]>(keys.bookings(userId), (list) =>
              list?.map((item) => (item.booking_ref === cancelled.booking_ref ? cancelled : item)),
            )
            send({ type: 'CANCEL_OK' })
          })
          .catch((error: unknown) => {
            if (error instanceof ApiError && error.status === 409) {
              void queryClient.invalidateQueries({ queryKey: ['bookings'] })
            }
            send({ type: 'CANCEL_FAILED', message: errorMessage(error) })
          })
      },
      cancelled: () => {
        holdStore.remove(booking.booking_ref)
        void checkoutSessions.forget(booking.booking_ref)
        refresh()
        router.replace('/orders')
      },
    },
  )

  useEffect(() => {
    if (!sessionId || started.current || alreadyPaid) return
    started.current = true
    send({ type: 'PAY' })
  }, [sessionId, alreadyPaid, send])

  useEffect(() => {
    if (hold?.state === 'expired' || booking.status === 'cancelled') send({ type: 'EXPIRE' })
  }, [hold?.state, booking.status, send])

  const { value, context } = state
  const journey = hold?.journey ?? journeyOf(booking)
  const trip = tripFromTickets(booking.tickets)

  if (value === 'paid' || booking.status === 'paid') {
    if (!online) return <Alert tone="ok" title="Payment complete">Reconnect to view your tickets.</Alert>
    return (
      <ScrollView contentContainerStyle={styles.page}>
        <Alert tone="ok" title="Payment complete">
          {booking.booking_ref}. Stay signed in and online to show your tickets at the gate.
        </Alert>
        {booking.tickets.map((ticket) => (
          <Button
            key={ticket.id}
            label={`Show QR for ${ticket.passenger_name}${trip.transfer ? `, ${ticket.train_code}` : ''}`}
            tone="secondary"
            onPress={() => router.push(`/ticket/${ticket.id}`)}
          />
        ))}
        <Button label="Book another trip" tone="secondary" onPress={() => router.replace('/')} />
      </ScrollView>
    )
  }

  const expiresAt = hold?.expiresAt ?? (booking.hold_expires_at ? parseServerInstant(booking.hold_expires_at) : Number.NaN)

  return (
    <ScrollView contentContainerStyle={styles.page}>
      {value === 'expired' ? (
        <Alert title="This hold has ended">{notice ?? holdEndedCopy(booking.status, context.error)}</Alert>
      ) : Number.isFinite(expiresAt) ? (
        <HoldTimer expiresAt={expiresAt} />
      ) : null}
      {trip.transfer ? <TripSummary trip={trip} /> : (
        <Text style={styles.journey}>
          {journey.trainCode} · {stationLabel(journey.origin)} to {stationLabel(journey.destination)}
        </Text>
      )}
      <Card>
        {booking.tickets.map((ticket) => (
          <View key={ticket.id} style={styles.ticketRow}>
            <Text style={styles.name}>{ticket.passenger_name}</Text>
            <Text style={styles.meta}>
              {trip.transfer
                ? `${ticket.train_code} · ${stationLabel(ticket.origin)} to ${stationLabel(ticket.destination)} · `
                : ''}
              Seat {ticket.seat_no}
              {ticket.seat_class === 'business' ? ' · Business' : ' · Second class'} · {formatMoney(ticket.fare)}
            </Text>
          </View>
        ))}
        <Text style={styles.total}>Total {formatMoney(booking.total_fare)}</Text>
        <Text style={styles.meta}>Booking reference {booking.booking_ref}</Text>
        {booking.contact_email || booking.contact_phone ? (
          <Text style={styles.meta}>{[booking.contact_email, booking.contact_phone].filter(Boolean).join(' · ')}</Text>
        ) : null}
      </Card>
      {value !== 'expired' && (notice || context.error) ? <Alert>{notice ?? context.error}</Alert> : null}
      {value !== 'expired' && (
        <Card>
          <Text style={styles.meta}>
            Sandbox only. Stripe’s test page asks for a card. Use 4242 4242 4242 4242, any future date, and any CVC. No real charge is made.
          </Text>
          <Button
            label={value === 'paying' ? (sessionId ? 'Confirming payment…' : 'Opening Stripe…') : `Pay ${formatMoney(booking.total_fare)}`}
            busy={value === 'paying'}
            disabled={!online || value === 'cancelling' || settling}
            onPress={() => send({ type: 'PAY' })}
          />
          {!online ? <Text style={styles.meta}>Connect to the internet to pay.</Text> : null}
          <Button
            label="Cancel and release seats"
            tone="danger"
            busy={value === 'cancelling'}
            disabled={value === 'paying' || settling}
            onPress={() => setAskCancel(true)}
          />
        </Card>
      )}
      {value === 'expired' && <Button label="Search again" onPress={() => router.replace('/')} />}
      {askCancel && (
        <ConfirmDialog
          title="Release these seats?"
          body={
            checkoutSessions.started(booking.booking_ref)
              ? 'If Stripe has already taken the payment, the ticket stays. If it has not, the seats are released.'
              : 'Other passengers will be able to book them straight away. You have not been charged.'
          }
          confirmLabel="Release seats"
          cancelLabel="Keep my hold"
          danger
          onCancel={() => setAskCancel(false)}
          onConfirm={() => {
            setAskCancel(false)
            const ref = booking.booking_ref
            if (!checkoutSessions.started(ref)) {
              send({ type: 'CANCEL' })
              return
            }
            setSettling(true)
            void settleBooking(ref, checkoutSessions.lookup(ref) ?? null)
              .then((outcome) => {
                if (outcome.type === 'paid') {
                  adoptPaidBooking(outcome.booking, userId)
                  refresh()
                  return
                }
                if (outcome.type === 'cancel') {
                  send({ type: 'CANCEL' })
                  return
                }
                setNotice(outcome.copy)
                if (outcome.type === 'refunded') void queryClient.invalidateQueries({ queryKey: ['bookings'] })
              })
              .finally(() => setSettling(false))
          }}
        />
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  journey: { fontSize: 16, fontWeight: '700', color: colors.brand800 },
  ticketRow: { gap: 2 },
  name: { fontWeight: '700', color: colors.text },
  meta: { color: colors.muted },
  total: { fontSize: 18, fontWeight: '700', color: colors.text },
})
