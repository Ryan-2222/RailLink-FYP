import { useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { usePathname, useRouter } from 'expo-router'
import { api } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { holdStore, useHolds } from '@/lib/holds'
import { queryClient } from '@/lib/queryClient'
import { colors } from '@/lib/theme'
import { useServerNow } from './HoldTimer'
import { countdown } from '../../../shared/src/format'
import type { Hold } from '../../../shared/src/holds'
import { ConfirmDialog } from './ui'

/**
 * Lives beside the navigator, so a hold expires on time whichever screen is open.
 * At zero the seats are released. The server would also do that on its own.
 */
export function HoldWatcher() {
  const session = useSession()
  const holds = useHolds().filter((hold) => hold.userId === session?.userId)
  const active = holds.filter((hold) => hold.state === 'active')
  const now = useServerNow(active.length > 0)
  const [expired, setExpired] = useState<Hold | null>(null)
  const released = useRef(new Set<string>())
  const router = useRouter()

  useEffect(() => {
    for (const hold of active) {
      if (hold.expiresAt > now || released.current.has(hold.ref)) continue
      released.current.add(hold.ref)
      holdStore.markExpired(hold.ref)
      setExpired(hold)
      api
        .cancel(hold.ref)
        .catch(() => {
          // Already paid, already expired, or offline. The server's own expiry covers the last two.
        })
        .finally(() => {
          void queryClient.invalidateQueries({ queryKey: ['bookings'] })
          void queryClient.invalidateQueries({ queryKey: ['seats'] })
          void queryClient.invalidateQueries({ queryKey: ['search'] })
        })
    }
  }, [active, now])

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
