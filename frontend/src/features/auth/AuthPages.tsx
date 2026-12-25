import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router'
import { api } from '@/lib/api/endpoints'
import { ApiError, errorMessage } from '@/lib/api/client'
import { authStore, useSession } from '@/lib/auth'
import { usePageTitle } from '@/lib/hooks'
import { Alert, Button, Card, Field, PageHeader } from '@/components/ui'

function safeNext(value: string | null) {
  // Only same-app paths, never "//evil.example".
  return value && value.startsWith('/') && !value.startsWith('//') ? value : '/'
}

export function LoginPage() {
  return <AuthPage mode="login" />
}

export function RegisterPage() {
  return <AuthPage mode="register" />
}

function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const registering = mode === 'register'
  const title = registering ? 'Create an account' : 'Sign in'
  const submitLabel = registering ? 'Create account' : 'Sign in'
  const pendingLabel = registering ? 'Creating account…' : 'Signing in…'
  usePageTitle(title)
  const session = useSession()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const next = safeNext(params.get('next'))
  const [expired] = useState(() => !registering && authStore.consumeExpired())
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState<{ email?: string; password?: string; confirm?: string }>({})

  const signIn = useMutation({
    mutationFn: async () => {
      if (registering) await api.register(email.trim(), password)
      return api.login(email.trim(), password)
    },
    onSuccess: ({ access_token }) => {
      // Remove the previous account's bookings before the new session opens the orders page.
      qc.removeQueries({ queryKey: ['bookings'] })
      authStore.signIn(access_token)
      navigate(next, { replace: true })
    },
  })

  if (!registering && session && !signIn.isPending) return <Navigate to={next} replace />

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (signIn.isPending) return
    const found: typeof errors = {}
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) found.email = 'Enter an email address like name@example.com'
    if (registering) {
      if (password.length < 6) found.password = 'Use at least 6 characters'
      if (confirm !== password) found.confirm = 'The two passwords do not match'
    } else if (!password) {
      found.password = 'Enter your password'
    }
    setErrors(found)
    const firstBad = (['email', 'password', 'confirm'] as const).find((field) => found[field])
    if (firstBad) {
      document.getElementById(`${mode}-${firstBad}`)?.focus()
      return
    }
    signIn.mutate()
  }

  function failure(error: unknown) {
    if (error instanceof ApiError) {
      if (registering && error.status === 409) {
        return 'An account with that email already exists. Try signing in.'
      }
      if (!registering && error.status === 401) return 'That email and password do not match an account.'
    }
    return errorMessage(error)
  }

  return (
    <div className="mx-auto max-w-md">
      {registering ? (
        <PageHeader title={title} back="/login" />
      ) : (
        <PageHeader title={title} subtitle="You need an account to choose seats and pay." />
      )}
      {expired && (
        <div className="mb-4">
          <Alert kind="warning" title="Your session ended">
            Please sign in again to continue.
          </Alert>
        </div>
      )}
      <Card>
        <form onSubmit={submit} noValidate className="space-y-4">
          {signIn.isError && <Alert kind="error">{failure(signIn.error)}</Alert>}
          <Field
            id={`${mode}-email`}
            label="Email"
            type="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={errors.email}
            required={!registering}
          />
          <Field
            id={`${mode}-password`}
            label="Password"
            hint={registering ? 'At least 6 characters.' : undefined}
            type="password"
            autoComplete={registering ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
            required={!registering}
          />
          {registering && (
            <Field
              id="register-confirm"
              label="Confirm password"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              error={errors.confirm}
            />
          )}
          <Button type="submit" block busy={signIn.isPending}>
            {signIn.isPending ? pendingLabel : submitLabel}
          </Button>
        </form>
      </Card>
      {!registering && <RegisterLink next={next} />}
    </div>
  )
}

function RegisterLink({ next }: { next: string }) {
  return (
    <>
      <p className="mt-4 text-center text-sm text-slate-700">
        New to RailLink?{' '}
        <Link
          to={`/register?next=${encodeURIComponent(next)}`}
          className="font-semibold text-brand-800 underline"
        >
          Create an account
        </Link>
      </p>
      {import.meta.env.DEV && (
        <p className="mt-6 rounded-lg border border-slate-300 p-3 text-center text-sm text-slate-700">
          Demo: <code>user@example.com</code> / <code>user12345</code> · admin: <code>admin@example.com</code>{' '}
          / <code>admin123</code>
        </p>
      )}
    </>
  )
}
