import { useCallback, useState } from 'react'
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useFocusEffect, useRouter } from 'expo-router'
import { useServerNow } from '@/components/HoldTimer'
import { HoldBanner } from '@/components/HoldWatcher'
import { Alert, Button, ConfirmDialog, Loading } from '@/components/ui'
import { api, errorMessage } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { useOnline } from '@/lib/online'
import { useHolds } from '@/lib/holds'
import { reconcileStartedHolds } from '@/lib/paymentClient'
import { visiblePaymentNote, type PaymentNote } from '@/lib/paymentRecovery'
import { useBookings } from '@/lib/queries'
import { keys, queryClient } from '@/lib/queryClient'
import { tripFromTickets } from '@/lib/journeys'
import { formatDate, formatMoney, hhmm, parseServerInstant, type Booking } from '@/lib/rail'
import { stationLabel } from '@/lib/stations'
import { colors, space } from '@/lib/theme'

const groups = [
  { id: 'reserved', title: 'Waiting for payment', match: (status: string) => status === 'reserved' },
  { id: 'paid', title: 'Paid', match: (status: string) => status === 'paid' || status === 'mixed' },
  { id: 'used', title: 'Checked in', match: (status: string) => status === 'used' },
  { id: 'cancelled', title: 'Cancelled or expired', match: (status: string) => status === 'cancelled' },
] as const

export default function OrdersScreen() {
  const session = useSession()
  const online = useOnline(true)
  const bookings = useBookings()
  const router = useRouter()
  const list = bookings.data ?? []
  const [notes, setNotes] = useState<Record<string, PaymentNote>>({})
  const [checking, setChecking] = useState(false)

  const userId = session?.userId
  const refetchBookings = bookings.refetch
  const refresh = useCallback(async () => {
    if (!userId || !online) return
    setChecking(true)
    try {
      await refetchBookings({ throwOnError: true })
      setNotes(await reconcileStartedHolds(userId))
    } catch {
      // A failed bookings load is already shown on this screen.
    } finally {
      setChecking(false)
    }
  }, [refetchBookings, userId, online])

  useFocusEffect(
    useCallback(() => {
      void refresh()
    }, [refresh]),
  )

  if (!session) {
    return (
      <View style={styles.page}>
        <Alert tone="warning" title="Sign in to see your orders">
          Bookings are kept on your account.
        </Alert>
        <Button label="Sign in" onPress={() => router.push({ pathname: '/login', params: { next: '/orders' } })} />
      </View>
    )
  }

  if (!online) {
    return <Alert tone="warning" title="Connect to view orders">Check your internet connection and try again.</Alert>
  }

  return (
    <ScrollView
      contentContainerStyle={styles.page}
      refreshControl={
        <RefreshControl refreshing={bookings.isRefetching || checking} onRefresh={() => void refresh()} />
      }
    >
      <HoldBanner />
      {bookings.isPending ? (
        <Loading label="Loading orders" />
      ) : bookings.isError ? (
        <Alert title="Orders could not be loaded">{errorMessage(bookings.error)}</Alert>
      ) : list.length === 0 ? (
        <Alert tone="warning" title="No orders yet">
          Search for a train to make a booking.
        </Alert>
      ) : (
        groups.map((group) => {
          const items = list.filter((booking) => group.match(booking.status))
          if (!items.length) return null
          return (
            <View key={group.id} style={styles.group}>
              <Text accessibilityRole="header" style={styles.heading}>
                {group.title}
              </Text>
              {items.map((booking) => (
                <OrderCard
                  key={booking.booking_ref}
                  booking={booking}
                  note={visiblePaymentNote(booking.status, notes[booking.booking_ref])}
                />
              ))}
            </View>
          )
        })
      )}
    </ScrollView>
  )
}

function OrderCard({ booking, note }: { booking: Booking; note?: PaymentNote }) {
  const session = useSession()
  const first = booking.tickets[0]
  const holds = useHolds()
  const hold = holds.find((item) => item.ref === booking.booking_ref)
  const router = useRouter()
  const [confirmRefund, setConfirmRefund] = useState(false)
  const [refundBusy, setRefundBusy] = useState(false)
  const [refundError, setRefundError] = useState<string | null>(null)
  const now = useServerNow(booking.status === 'reserved')
  if (!first) return null
  const trip = tripFromTickets(booking.tickets)
  const expires = hold?.expiresAt ?? (booking.hold_expires_at ? parseServerInstant(booking.hold_expires_at) : null)
  const refundable = booking.status === 'paid' && booking.refund_available != null

  const requestRefund = async () => {
    if (refundBusy || !session) return
    setRefundBusy(true)
    setRefundError(null)
    try {
      const updated = await api.cancel(booking.booking_ref)
      queryClient.setQueryData<Booking[]>(keys.bookings(session.userId), (current) =>
        current?.map((item) => (item.booking_ref === updated.booking_ref ? updated : item)),
      )
      void queryClient.invalidateQueries({ queryKey: keys.searchRoot })
      void queryClient.invalidateQueries({ queryKey: ['seats'] })
      setConfirmRefund(false)
    } catch (caught) {
      setConfirmRefund(false)
      setRefundError(errorMessage(caught))
    } finally {
      setRefundBusy(false)
    }
  }

  return (
    <View style={styles.card}>
      <Text style={styles.title}>
        {stationLabel(trip.origin)} to {stationLabel(trip.destination)}
      </Text>
      <Text style={styles.meta}>
        {trip.trainCode} · {formatDate(first.service_date)} · {hhmm(trip.departAt)}
      </Text>
      {trip.transfer ? (
        <Text style={styles.meta}>
          Change at {stationLabel(trip.interchange)}
          {trip.waitMinutes != null ? ` · wait ${trip.waitMinutes} min` : ''}
        </Text>
      ) : null}
      {trip.transfer
        ? trip.legs.map((leg) => (
            <Text key={leg.trainCode + leg.origin} style={styles.meta}>
              {leg.trainCode} · {stationLabel(leg.origin)} to {stationLabel(leg.destination)} ·{' '}
              {leg.seats.map((seat) => `${seat.passenger} seat ${seat.seat}`).join(', ')}
            </Text>
          ))
        : null}
      {trip.transfer
        ? null
        : booking.tickets.map((ticket) => (
            <Text key={ticket.id} style={styles.meta}>
              {ticket.passenger_name} · seat {ticket.seat_no}
              {ticket.seat_class === 'business' ? ' · business' : ''}
            </Text>
          ))}
      <Text style={styles.fare}>{formatMoney(booking.total_fare)}</Text>
      <Text style={styles.ref}>{booking.booking_ref}</Text>
      {booking.contact_email || booking.contact_phone ? (
        <Text style={styles.meta}>{[booking.contact_email, booking.contact_phone].filter(Boolean).join(' · ')}</Text>
      ) : null}
      {note ? (
        <Alert tone={note.tone} title={note.title}>
          {note.text}
        </Alert>
      ) : null}
      {booking.status === 'reserved' && (
        <View style={styles.actions}>
          {expires && expires > now && hold?.state !== 'expired' ? (
            <Text style={styles.meta}>Hold still open</Text>
          ) : null}
          <Button label="Pay or cancel" onPress={() => router.push(`/checkout/${booking.booking_ref}`)} />
        </View>
      )}
      {(booking.status === 'paid' || booking.status === 'mixed') && (
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push(booking.tickets.length > 1 ? '/tickets' : `/ticket/${first.id}`)}
          style={styles.linkHit}
        >
          <Text style={styles.link}>{booking.tickets.length > 1 ? 'Show tickets' : 'Show ticket'}</Text>
        </Pressable>
      )}
      {booking.refund_amount != null ? (
        <Text style={styles.meta}>
          Refunded {formatMoney(booking.refund_amount)}
          {booking.refund_id ? ` · ${booking.refund_id}` : ''}
        </Text>
      ) : null}
      {refundable ? (
        <View style={styles.actions}>
          <Text style={styles.meta}>
            Cancelling now refunds the full fare, {formatMoney(booking.refund_available ?? 0)}.
          </Text>
          <Button
            label={refundBusy ? 'Refunding…' : 'Cancel and refund'}
            tone="danger"
            busy={refundBusy}
            onPress={() => {
              setRefundError(null)
              setConfirmRefund(true)
            }}
          />
        </View>
      ) : null}
      {booking.status === 'paid' && booking.refund_unavailable_reason ? (
        <Text style={styles.meta}>{booking.refund_unavailable_reason}</Text>
      ) : null}
      {refundError ? <Alert>{refundError}</Alert> : null}
      {confirmRefund && (
        <ConfirmDialog
          title="Cancel and refund this booking?"
          body={`You will receive ${formatMoney(booking.refund_available ?? 0)} back. The seats on this part of the journey will be released.`}
          confirmLabel="Confirm refund"
          cancelLabel="Keep my booking"
          danger
          onCancel={() => setConfirmRefund(false)}
          onConfirm={() => void requestRefund()}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  group: { gap: 8 },
  heading: { fontSize: 18, fontWeight: '700', color: colors.text },
  card: { backgroundColor: colors.white, borderRadius: 16, padding: 16, gap: 4, borderWidth: 1, borderColor: colors.line },
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  meta: { color: colors.muted },
  fare: { fontWeight: '700', color: colors.text, marginTop: 6 },
  ref: { fontFamily: 'monospace', color: colors.muted },
  actions: { marginTop: 8 },
  linkHit: { minHeight: space.tap, justifyContent: 'center' },
  link: { color: colors.brand800, fontWeight: '700' },
})
