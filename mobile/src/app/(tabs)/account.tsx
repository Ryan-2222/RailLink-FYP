import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { Alert, Button, Card, ConfirmDialog, Field } from '@/components/ui'
import { api, errorMessage } from '@/lib/api'
import { useApiBase, apiBaseStore, defaultApiBase } from '@/lib/apiBase'
import { authStore, useSession } from '@/lib/auth'
import { checkoutSessions } from '@/lib/checkoutSessions'
import { holdStore } from '@/lib/holds'
import { useSavedPassengers } from '@/lib/queries'
import { keys, queryClient } from '@/lib/queryClient'
import { colors } from '@/lib/theme'

export default function AccountScreen() {
  const session = useSession()
  const router = useRouter()
  const current = useApiBase()
  const [draft, setDraft] = useState(current)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [confirmOut, setConfirmOut] = useState(false)

  const saveBase = async (reset = false) => {
    setSaved(false)
    try {
      if (reset) await apiBaseStore.clear()
      else await apiBaseStore.set(draft)
      setDraft(apiBaseStore.current())
      setError(null)
      setSaved(true)
      void queryClient.invalidateQueries()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That address could not be saved')
    }
  }

  const signOut = async () => {
    const userId = session?.userId
    const signingOut = authStore.signOut()
    if (userId) {
      holdStore.removeUser(userId)
      await checkoutSessions.forgetUser(userId)
    }
    await signingOut
    queryClient.clear()
    setConfirmOut(false)
    router.replace('/')
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      {session ? (
        <>
          <Card>
            <Text style={styles.email}>{session.email}</Text>
            <Text style={styles.meta}>{session.isAdmin ? 'Admin account. The Gate tab checks tickets.' : 'Passenger account.'}</Text>
            <Button label="Sign out" tone="danger" onPress={() => setConfirmOut(true)} />
          </Card>
          <SavedPassengers userId={session.userId} />
        </>
      ) : (
        <Card>
          <Text style={styles.meta}>Sign in to book seats and view your tickets online.</Text>
          <Button label="Sign in" onPress={() => router.push('/login')} />
        </Card>
      )}

      <Card>
        <Text accessibilityRole="header" style={styles.heading}>
          API server
        </Text>
        {session ? (
          <>
            <Text style={styles.meta}>{current}</Text>
            <Text style={styles.meta}>Sign out to change the API server.</Text>
          </>
        ) : (
          <>
            <Text style={styles.meta}>
              Use a trusted server. On a phone, enter the computer’s LAN address, for example http://192.168.1.20:8000. The Android emulator uses http://10.0.2.2:8000. Omit /api.
            </Text>
            <Field label="API base URL" value={draft} onChangeText={setDraft} error={error ?? undefined} autoComplete="off" />
            <Button label="Save server" onPress={() => void saveBase()} />
            <Button label="Use the default" tone="secondary" onPress={() => void saveBase(true)} />
            {saved ? <Alert tone="ok">Saved. Requests now go to {current}.</Alert> : null}
            <Text style={styles.meta}>Default on this device: {defaultApiBase()}</Text>
          </>
        )}
      </Card>

      {confirmOut && (
        <ConfirmDialog
          title="Sign out of RailLink?"
          body="You will need to sign in again to view your tickets."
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

function SavedPassengers({ userId }: { userId: number }) {
  const passengers = useSavedPassengers()
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: keys.passengers(userId) })
  }

  const add = async () => {
    const trimmed = name.trim()
    if (!trimmed) {
      setError('Enter a name')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await api.addPassenger(trimmed)
      setName('')
      await refresh()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: number) => {
    setError(null)
    try {
      await api.removePassenger(id)
      await refresh()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <Card>
      <Text accessibilityRole="header" style={styles.heading}>
        Saved passengers
      </Text>
      {passengers.isError ? <Alert>{errorMessage(passengers.error)}</Alert> : null}
      {passengers.data?.length
        ? passengers.data.map((passenger) => (
            <View key={passenger.id} style={styles.row}>
              <Text style={styles.name}>{passenger.name}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${passenger.name}`} onPress={() => void remove(passenger.id)}>
                <Text style={styles.remove}>Remove</Text>
              </Pressable>
            </View>
          ))
        : passengers.isSuccess ? (
            <Text style={styles.meta}>People you book for are listed here so you can pick them next time.</Text>
          ) : null}
      <Field label="Add a passenger" value={name} onChangeText={setName} error={error ?? undefined} />
      <Button label="Add" tone="secondary" busy={busy} onPress={() => void add()} />
    </Card>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  email: { fontSize: 18, fontWeight: '700', color: colors.text },
  meta: { color: colors.muted },
  heading: { fontSize: 18, fontWeight: '700', color: colors.text },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 44 },
  name: { color: colors.text, fontSize: 16, flex: 1 },
  remove: { color: colors.danger, fontWeight: '700' },
})
