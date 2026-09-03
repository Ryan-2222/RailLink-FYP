import { useEffect, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { countdown, spokenCountdown } from '../../../shared/src/format'
import { serverClock } from '../../../shared/src/serverClock'
import { HOLD_MINUTES } from '@/lib/holds'
import { colors } from '@/lib/theme'

/** Re-reads the server clock every second, including after the app wakes. */
export function useServerNow(enabled = true) {
  const [now, setNow] = useState(() => serverClock.now())
  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const current = serverClock.now()
      setNow(current)
      timer = setTimeout(tick, 1000 - (current % 1000) + 5)
    }
    tick()
    const unsubscribe = serverClock.subscribe(() => setNow(serverClock.now()))
    return () => {
      clearTimeout(timer)
      unsubscribe()
    }
  }, [enabled])
  return now
}

export function HoldTimer({ expiresAt }: { expiresAt: number }) {
  const now = useServerNow(Number.isFinite(expiresAt))
  const remaining = Math.max(0, expiresAt - now)
  const fraction = Math.min(1, remaining / (HOLD_MINUTES * 60_000))
  const urgent = remaining <= 60_000
  const spoken = spokenCountdown(remaining)
  const uncertainty = serverClock.uncertainty()
  return (
    <View style={[styles.box, urgent ? styles.urgent : styles.calm]} accessibilityRole="summary">
      <Text style={styles.title}>Seats held for you</Text>
      <Text style={styles.body}>Pay before the timer ends or the seats go back on sale.</Text>
      <Text accessibilityRole="timer" accessibilityLabel={`${spoken} left`} style={[styles.clock, urgent && styles.clockUrgent]}>
        {countdown(remaining)}
      </Text>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel="Hold time remaining"
        accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100) }}
        style={styles.track}
      >
        <View style={[styles.fill, urgent && styles.fillUrgent, { width: `${fraction * 100}%` }]} />
      </View>
      <Text style={styles.sync}>
        {uncertainty === null
          ? 'Timed by this device until the server clock is reached.'
          : `Synced to the server clock, about ±${(uncertainty / 1000).toFixed(1)} s.`}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  box: { borderRadius: 16, padding: 16, gap: 6, borderWidth: 1 },
  calm: { backgroundColor: colors.amberBg, borderColor: '#fcd34d' },
  urgent: { backgroundColor: colors.dangerBg, borderColor: '#fca5a5' },
  title: { fontWeight: '700', color: colors.warning },
  body: { color: colors.text },
  clock: { fontSize: 32, fontWeight: '700', fontVariant: ['tabular-nums'], color: colors.warning },
  clockUrgent: { color: colors.danger },
  track: { height: 8, borderRadius: 99, backgroundColor: colors.white, overflow: 'hidden' },
  fill: { height: 8, backgroundColor: '#d97706' },
  fillUrgent: { backgroundColor: colors.danger },
  sync: { color: colors.muted, fontSize: 12 },
})
