import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, Text } from 'react-native'
import { Alert, Button, Card } from '@/components/ui'
import { api, errorMessage, type WaitingRoomStatus } from '@/lib/api'
import { admission } from '@/lib/admission'
import { colors } from '@/lib/theme'

function remember(result: WaitingRoomStatus) {
  if (result.admitted && result.token) admission.set(result.token, result.expires_at)
  if (result.bypass) admission.clear()
}

/** Same queue the website shows before a flash-sale booking. */
export function WaitingRoom({ summary, onAdmitted }: { summary: string; onAdmitted: () => void }) {
  const [status, setStatus] = useState<WaitingRoomStatus | null>(null)
  const [joined, setJoined] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!joined || status?.admitted) return
    const timer = setInterval(() => {
      api
        .waitingRoom()
        .then((result) => {
          remember(result)
          setStatus(result)
        })
        .catch((reason: unknown) => setError(errorMessage(reason)))
    }, 1000)
    return () => clearInterval(timer)
  }, [joined, status?.admitted])

  const join = () => {
    setBusy(true)
    setError(null)
    api
      .joinWaitingRoom()
      .then((result) => {
        remember(result)
        setStatus(result)
        setJoined(true)
      })
      .catch((reason: unknown) => setError(errorMessage(reason)))
      .finally(() => setBusy(false))
  }

  const place = status?.position
  const waitingText =
    place == null
      ? 'Waiting for a place in the queue.'
      : place === 1
        ? 'You are number 1 in the queue. You are next.'
        : `You are number ${place} in the queue. ${status?.ahead ?? place - 1} people are ahead of you.`

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text accessibilityRole="header" style={styles.title}>
        Waiting room
      </Text>
      <Text style={styles.summary}>{summary}</Text>
      <Card>
        <Text style={styles.body}>
          A lot of people are booking at once. Join the queue so the train is not overwhelmed. Your place is kept in the order you arrived.
        </Text>
        {error ? <Alert>{error}</Alert> : null}
        {!joined ? <Button label="Join the queue" busy={busy} onPress={join} /> : null}
        {joined && status && !status.admitted ? (
          <Text accessibilityRole="text" accessibilityLiveRegion="polite" style={styles.status}>
            {waitingText}
          </Text>
        ) : null}
        {status?.admitted ? (
          <>
            <Text accessibilityLiveRegion="polite" style={styles.admitted}>
              You are in. Choose your passengers and seats before the place expires.
            </Text>
            <Button label="Choose passengers" onPress={onAdmitted} />
          </>
        ) : null}
      </Card>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  title: { fontSize: 22, fontWeight: '700', color: colors.text },
  summary: { color: colors.brand800, fontWeight: '700' },
  body: { color: colors.text, fontSize: 16, lineHeight: 22 },
  status: { color: colors.text, fontWeight: '700' },
  admitted: { color: colors.ok, fontWeight: '700' },
})
