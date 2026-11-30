import { useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { usePathname, useRouter } from 'expo-router'
import { ApiError, api } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { checkoutSessions } from '@/lib/checkoutSessions'
import { holdStore, useHolds } from '@/lib/holds'
import { adoptPaidBooking, settleBooking } from '@/lib/paymentClient'
import { queryClient } from '@/lib/queryClient'
import { useBookings } from '@/lib/queries'
import { stationLabel } from '@/lib/stations'
import { colors } from '@/lib/theme'
import { useServerNow } from './HoldTimer'
import { countdown } from '../../../shared/src/format'
import { holdReleasePlan, type Hold } from '../../../shared/src/holds'
import { ConfirmDialog } from './ui'

/**
 * Lives beside the navigator, so a hold expires on time whichever screen is open.
 * A checkout that this phone started is confirmed or reconciled before any cancel.
 * Cancelling a reserved booking that Stripe has already captured refunds the charge.
 */
export function HoldWatcher() {
  const session = useSession()
  const bookings = useBookings()
  const holds = useHolds().filter((hold) => hold.userId === session?.userId)
  const active = holds.filter((hold) => hold.state === 'active')
  const now = useServerNow(active.length > 0)
  const [expired, setExpired] = useState<{ hold: Hold; body: string } | null>(null)
  const done = useRef(new Set<string>())
  const working = useRef(new Set<string>())
  const pauseUntil = useRef(new Map<string, number>())
  const router = useRouter()
  const userId = session?.userId

  useEffect(() => {
    const ready = bookings.isFetchedAfterMount
    for (const hold of active) {
      if (done.current.has(hold.ref) || working.current.has(hold.ref)) continue
      if ((pauseUntil.current.get(hold.ref) ?? 0) > Date.now()) continue
      const booking = ready ? bookings.data?.find((item) => item.booking_ref === hold.ref) : undefined
      const plan = holdReleasePlan(booking, hold.expiresAt, now, ready)
      if (plan.action === 'wait') continue
      if (plan.action === 'keep') {
        if (plan.deadline !== null && plan.deadline !== hold.expiresAt) {
          holdStore.add({ ...hold, expiresAt: plan.deadline, state: 'active' })
        }
        continue
      }
      if (plan.action === 'drop') {
        holdStore.remove(hold.ref)
        void checkoutSessions.forget(hold.ref)
        setExpired((current) => (current?.hold.ref === hold.ref ? null : current))
        continue
      }
      working.current.add(hold.ref)
      void releaseHold(hold, userId)
        .catch(() => ({ type: 'retry' as const }))
        .then((result) => {
          if (result.type === 'retry') {
            pauseUntil.current.set(hold.ref, Date.now() + 20_000)
            return
          }
          done.current.add(hold.ref)
          pauseUntil.current.delete(hold.ref)
          if (result.type === 'tell') setExpired({ hold, body: result.body })
        })
        .finally(() => {
          working.current.delete(hold.ref)
          void queryClient.invalidateQueries({ queryKey: ['bookings'] })
          void queryClient.invalidateQueries({ queryKey: ['seats'] })
          void queryClient.invalidateQueries({ queryKey: ['search'] })
        })
    }
  }, [active, now, bookings.data, bookings.isFetchedAfterMount, userId])

  return (
    <>
      {expired && (
        <ConfirmDialog
          title="Your hold has ended"
          body={expired.body}
          confirmLabel="Back to search"
          cancelLabel="Close"
          onCancel={() => {
            holdStore.remove(expired.hold.ref)
            setExpired(null)
          }}
          onConfirm={() => {
            holdStore.remove(expired.hold.ref)
            setExpired(null)
            router.replace('/')
          }}
        />
      )}
    </>
  )
}

type ReleaseResult = { type: 'retry' } | { type: 'quiet' } | { type: 'tell'; body: string }

async function releaseHold(hold: Hold, userId: number | undefined): Promise<ReleaseResult> {
  const known = checkoutSessions.lookup(hold.ref)
  if (known !== undefined) {
    const outcome = await settleBooking(hold.ref, known)
    if (outcome.type === 'paid') {
      if (userId !== undefined) adoptPaidBooking(outcome.booking, userId)
      else holdStore.remove(hold.ref)
      await checkoutSessions.forget(hold.ref)
      return { type: 'quiet' }
    }
    if (outcome.type === 'leave') return { type: 'retry' }
    if (outcome.type === 'refunded') {
      holdStore.markExpired(hold.ref)
      await checkoutSessions.forget(hold.ref)
      return { type: 'tell', body: outcome.copy }
    }
  }
  try {
    const updated = await api.cancel(hold.ref, { unpaidOnly: true })
    if (updated.status !== 'cancelled') {
      holdStore.remove(hold.ref)
      return { type: 'quiet' }
    }
    holdStore.markExpired(hold.ref)
    await checkoutSessions.forget(hold.ref)
    if (updated.refund_id) {
      return { type: 'tell', body: 'The hold ended and the card charge was refunded. The seats have been released.' }
    }
    const where = `${hold.journey.trainCode} (${stationLabel(hold.journey.origin)} to ${stationLabel(hold.journey.destination)})`
    return {
      type: 'tell',
      body: `The seats on ${where} were not paid in time, so they have been released. Nothing was charged.`,
    }
  } catch (error) {
    // 503 means Stripe could not be read after checkout. Cancelling then would
    // refund a charge the phone could not see, so the hold stays.
    if (error instanceof ApiError && error.status === 503) return { type: 'retry' }
    if (error instanceof ApiError && (error.status === 409 || error.status === 400)) {
      holdStore.remove(hold.ref)
      await checkoutSessions.forget(hold.ref)
      return { type: 'quiet' }
    }
    return { type: 'retry' }
  }
}

export function HoldBanner() {
  const session = useSession()
  const holds = useHolds().filter((hold) => hold.userId === session?.userId && hold.state === 'active')
  const now = useServerNow(holds.length > 0)
  const router = useRouter()
  const path = usePathname()
  const soonest = [...holds].sort((a, b) => a.expiresAt - b.expiresAt)[0]
  if (!soonest || path === `/checkout/${soonest.ref}`) return null
  return (
    <View style={styles.banner}>
      <Text style={styles.bannerText}>
        Seats on hold for {soonest.journey.trainCode}. {countdown(Math.max(0, soonest.expiresAt - now))} left.
      </Text>
      <Pressable accessibilityRole="button" onPress={() => router.push(`/checkout/${soonest.ref}`)} style={styles.pay}>
        <Text style={styles.payText}>Pay now</Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  banner: {
    backgroundColor: colors.amberBg,
    borderRadius: 12,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  bannerText: { flex: 1, color: '#78350f' },
  pay: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  payText: { color: colors.brand800, fontWeight: '700', textDecorationLine: 'underline' },
})
