import { useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text } from 'react-native'
import { useLocalSearchParams, useRouter } from 'expo-router'
import { Alert, Button, Card, Field } from '@/components/ui'
import { ApiError, api, errorMessage } from '@/lib/api'
import { authStore, useSession } from '@/lib/auth'
import { one } from '@/lib/params'
import { queryClient } from '@/lib/queryClient'
import { colors } from '@/lib/theme'

function safeNext(value: string) {
  return value.startsWith('/') && !value.startsWith('//') ? value : '/'
}

export default function LoginScreen() {
  const session = useSession()
  const router = useRouter()
  const params = useLocalSearchParams<{ next?: string }>()
  const next = safeNext(one(params.next))
  const [expired] = useState(() => authStore.consumeExpired())
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (session && !busy) router.replace(next)
  }, [session, busy, next, router])

  const submit = async () => {
    if (busy) return
    const found: typeof errors = {}
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) found.email = 'Enter an email address like name@example.com'
    if (!password) found.password = 'Enter your password'
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true)
    setFormError(null)
    try {
      const { access_token } = await api.login(email.trim(), password)
      queryClient.clear()
      await authStore.signIn(access_token)
      router.replace(next)
    } catch (error) {
      setFormError(
        error instanceof ApiError && error.status === 401
          ? 'That email and password do not match an account.'
          : errorMessage(error),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Text style={styles.lead}>You need an account to choose seats and pay.</Text>
      {expired ? <Alert tone="warning" title="Your session ended">Please sign in again to continue.</Alert> : null}
      <Card>
        {formError ? <Alert>{formError}</Alert> : null}
        <Field label="Email" value={email} onChangeText={setEmail} error={errors.email} keyboard="email-address" autoComplete="email" />
        <Field label="Password" value={password} onChangeText={setPassword} error={errors.password} secure autoComplete="current-password" />
        <Button label={busy ? 'Signing in…' : 'Sign in'} busy={busy} onPress={() => void submit()} />
      </Card>
      <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/register', params: { next } })} style={styles.linkHit}>
        <Text style={styles.link}>New to RailLink? Create an account</Text>
      </Pressable>
      <Text style={styles.demo}>Demo: user@example.com / user12345. Admin: admin@example.com / admin123.</Text>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  lead: { color: colors.muted },
  linkHit: { minHeight: 48, justifyContent: 'center' },
  link: { color: colors.brand800, fontWeight: '700', textAlign: 'center' },
  demo: { color: colors.muted, textAlign: 'center' },
})
