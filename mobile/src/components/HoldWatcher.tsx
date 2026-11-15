import { useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { usePathname, useRouter } from 'expo-router'
import { ApiError, api } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { holdStore, useHolds } from '@/lib/holds'
import { queryClient } from '@/lib/queryClient'
import { useBookings } from '@/lib/queries'
import { colors } from '@/lib/theme'
import { useServerNow } from './HoldTimer'
import { countdown } from '../../../shared/src/format'
import { holdReleasePlan, type Hold } from '../../../shared/src/holds'
import { ConfirmDialog } from './ui'

/**
 * Lives beside the navigator, so a hold expires on time whichever screen is open.
 * At zero the seats are released. The server would also do that on its own.
 */
export function HoldWatcher() {
  const session = useSession()
  const bookings = useBookings()
  const holds = useHolds().filter((hold) => hold.userId === session?.userId)
  const active = holds.filter((hold) => hold.state === 'active')
  const now = useServerNow(active.length > 0)
  const [expired, setExpired] = useState<Hold | null>(null)
  const released = useRef(new Set<string>())
  const router = useRouter()

  useEffect(() => {
    const ready = bookings.isFetchedAfterMount
    for (const hold of active) {
      if (released.current.has(hold.ref)) continue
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
        setExpired((current) => (current?.ref === hold.ref ? null : current))
        continue
      }
      released.current.add(hold.ref)
      holdStore.markExpired(hold.ref)
      api
        .cancel(hold.ref, { unpaidOnly: true })
        .then((updated) => {
          if (updated.status !== 'cancelled') {
            holdStore.remove(hold.ref)
            return
          }
          setExpired(hold)
        })
        .catch((error: unknown) => {
          // 409 means the booking was paid before this timer landed.
          // Anything else did not confirm a release, so do not say the seats
          // were freed or that nothing was charged.
          if (error instanceof ApiError && (error.status === 409 || error.status === 400)) {
            holdStore.remove(hold.ref)
          }
        })
        .finally(() => {
          void queryClient.invalidateQueries({ queryKey: ['bookings'] })
          void queryClient.invalidateQueries({ queryKey: ['seats'] })
          void queryClient.invalidateQueries({ queryKey: ['search'] })
        })
    }
  }, [active, now, bookings.data, bookings.isFetchedAfterMount])

  return (
    <>
      {expired && (
        <ConfirmDialog
          title="Your hold has ended"
          body={`The seats on ${expired.journey.trainCode} (${expired.journey.origin} to ${expired.journey.destination}) were not paid in time, so they have been released. Nothing was charged.`}
          confirmLabel="Back to search"
          cancelLabel="Close"
          onCancel={() => {
            holdStore.remove(expired.ref)
            setExpired(null)
          }}
          onConfirm={() => {
            holdStore.remove(expired.ref)
            setExpired(null)
            router.replace('/')
          }}
        />
      )}
    </>
  )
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
