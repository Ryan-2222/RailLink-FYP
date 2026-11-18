import { useState } from 'react'
import { ScrollView, StyleSheet, Text } from 'react-native'
import { useRouter } from 'expo-router'
import { Alert, Button, Card, ConfirmDialog, Field } from '@/components/ui'
import { useApiBase, apiBaseStore, defaultApiBase } from '@/lib/apiBase'
import { authStore, useSession } from '@/lib/auth'
import { checkoutSessions } from '@/lib/checkoutSessions'
import { holdStore } from '@/lib/holds'
import { queryClient } from '@/lib/queryClient'
import { colors } from '@/lib/theme'
import { walletStore } from '@/lib/wallet'

export default function AccountScreen() {
  const session = useSession()
  const router = useRouter()
  const current = useApiBase()
  const [draft, setDraft] = useState(current)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [confirmOut, setConfirmOut] = useState(false)

  const saveBase = async () => {
    setSaved(false)
    try {
      await apiBaseStore.set(draft)
      setError(null)
      setSaved(true)
      void queryClient.invalidateQueries()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That address could not be saved')
    }
  }

  const signOut = async () => {
    const userId = session?.userId
    if (userId) {
      holdStore.removeUser(userId)
      walletStore.removeUser(userId)
      await checkoutSessions.forgetUser(userId)
    }
    await authStore.signOut()
    queryClient.clear()
    setConfirmOut(false)
    router.replace('/')
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      {session ? (
        <Card>
          <Text style={styles.email}>{session.email}</Text>
          <Text style={styles.meta}>{session.isAdmin ? 'Admin account. The Gate tab checks tickets.' : 'Passenger account.'}</Text>
          <Button label="Sign out" tone="danger" onPress={() => setConfirmOut(true)} />
        </Card>
      ) : (
        <Card>
          <Text style={styles.meta}>Sign in to book seats and open tickets saved on this phone.</Text>
          <Button label="Sign in" onPress={() => router.push('/login')} />
        </Card>
      )}

      <Card>
        <Text accessibilityRole="header" style={styles.heading}>
          API server
        </Text>
        <Text style={styles.meta}>
          A phone cannot use localhost for your computer. Use the computer’s LAN address, for example http://192.168.1.20:8000. The Android emulator uses http://10.0.2.2:8000. Do not add /api.
        </Text>
        <Field label="API base URL" value={draft} onChangeText={setDraft} error={error ?? undefined} autoComplete="off" />
        <Button label="Save server" onPress={() => void saveBase()} />
        <Button
          label="Use the default"
          tone="secondary"
          onPress={() => {
            void apiBaseStore.clear()
            setDraft(defaultApiBase())
            setError(null)
            setSaved(true)
          }}
        />
        {saved ? <Alert tone="ok">Saved. Requests now go to {current}.</Alert> : null}
        <Text style={styles.meta}>Default on this device: {defaultApiBase()}</Text>
      </Card>

      {confirmOut && (
        <ConfirmDialog
          title="Sign out of RailLink?"
          body="Your paid tickets will no longer open offline on this device until you sign in again with a connection."
          confirmLabel="Sign out"
          cancelLabel="Stay signed in"
          danger
          onCancel={() => setConfirmOut(false)}
          onConfirm={() => void signOut()}
        />
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  email: { fontSize: 18, fontWeight: '700', color: colors.text },
  meta: { color: colors.muted },
  heading: { fontSize: 18, fontWeight: '700', color: colors.text },
})
