import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, Text } from 'react-native'
import { Alert, Button, Card } from '@/components/ui'
import { api, type WaitingRoomStatus } from '@/lib/api'
import { waitingText, watchWaitingRoom } from '../../../shared/src/waitingRoom'
import { admission } from '@/lib/admission'
import { colors } from '@/lib/theme'

/** Same queue the website shows before a flash-sale booking. */
export function WaitingRoom({ summary, onAdmitted }: { summary: string; onAdmitted: () => void }) {
  const [status, setStatus] = useState<WaitingRoomStatus | null>(null)
  const [joining, setJoining] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const join = () => {
    setError(null)
    setJoining(true)
  }

  useEffect(() => {
    if (!joining) return
    return watchWaitingRoom(
      api,
      admission,
      (result) => {
        setError(null)
        setStatus(result)
      },
      (message, initial) => {
        setError(message)
        if (initial) setJoining(false)
      },
    )
  }, [joining])

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text accessibilityRole="header" style={styles.title}>
        Waiting room
      </Text>
      <Text style={styles.summary}>{summary}</Text>
      <Card>
        <Text style={styles.body}>
          A lot of people are booking at once. Join the queue so the train is not overwhelmed. Your place is
          kept in the order you arrived.
        </Text>
        {error ? <Alert>{error}</Alert> : null}
        {!status ? <Button label="Join the queue" busy={joining} onPress={join} /> : null}
        {status && !status.admitted ? (
          <Text accessibilityRole="text" accessibilityLiveRegion="polite" style={styles.status}>
            {waitingText(status)}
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
