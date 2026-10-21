import { useState } from 'react'
import { ScrollView, StyleSheet } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { Alert, Button, Card, Field } from '@/components/ui'
import { ApiError, api, errorMessage } from '@/lib/api'
import { authStore } from '@/lib/auth'
import { one } from '@/lib/params'
import { queryClient } from '@/lib/queryClient'

function safeNext(value: string) {
  return value.startsWith('/') && !value.startsWith('//') ? value : '/'
}

export default function RegisterScreen() {
  const router = useRouter()
  const params = useLocalSearchParams<{ next?: string }>()
  const next = safeNext(one(params.next))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState<{ email?: string; password?: string; confirm?: string }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (busy) return
    const found: typeof errors = {}
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) found.email = 'Enter an email address like name@example.com'
    if (password.length < 6) found.password = 'Use at least 6 characters'
    if (confirm !== password) found.confirm = 'The two passwords do not match'
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true)
    setFormError(null)
    try {
      await api.register(email.trim(), password)
      const { access_token } = await api.login(email.trim(), password)
      queryClient.clear()
      await authStore.signIn(access_token)
      router.replace(next)
    } catch (error) {
      setFormError(
        error instanceof ApiError && error.status === 409
          ? 'An account with that email already exists. Try signing in.'
          : errorMessage(error),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Card>
        {formError ? <Alert>{formError}</Alert> : null}
        <Field label="Email" value={email} onChangeText={setEmail} error={errors.email} keyboard="email-address" autoComplete="email" />
        <Field label="Password" value={password} onChangeText={setPassword} error={errors.password} hint="At least 6 characters." secure autoComplete="new-password" />
        <Field label="Confirm password" value={confirm} onChangeText={setConfirm} error={errors.confirm} secure autoComplete="new-password" />
        <Button label={busy ? 'Creating account…' : 'Create account'} busy={busy} onPress={() => void submit()} />
      </Card>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16 },
})
