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
  usePageTitle('Sign in')
  const session = useSession()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const next = safeNext(params.get('next'))
  const [expired] = useState(() => authStore.consumeExpired())
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({})

  const login = useMutation({
    mutationFn: () => api.login(email.trim(), password),
    onSuccess: ({ access_token }) => {
      // A different account may have used this device; drop its cached data.
      qc.removeQueries({ queryKey: ['bookings'] })
      authStore.signIn(access_token)
      navigate(next, { replace: true })
    },
  })

  if (session && !login.isPending) return <Navigate to={next} replace />

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (login.isPending) return
    const found: typeof errors = {}
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) found.email = 'Enter an email address like name@example.com'
    if (!password) found.password = 'Enter your password'
    setErrors(found)
    if (Object.keys(found).length) {
      document.getElementById(found.email ? 'login-email' : 'login-password')?.focus()
      return
    }
    login.mutate()
  }

  return (
    <div className="mx-auto max-w-md">
      <PageHeader title="Sign in" subtitle="You need an account to choose seats and pay." />
      {expired && (
        <div className="mb-4">
          <Alert kind="warning" title="Your session ended">
            Please sign in again to continue.
          </Alert>
        </div>
      )}
      <Card>
        <form onSubmit={submit} noValidate className="space-y-4">
          {login.isError && (
            <Alert kind="error">
              {login.error instanceof ApiError && login.error.status === 401
                ? 'That email and password do not match an account.'
                : errorMessage(login.error)}
            </Alert>
          )}
          <Field
            id="login-email"
            label="Email"
            type="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={errors.email}
            required
          />
          <Field
            id="login-password"
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
            required
          />
          <Button type="submit" block busy={login.isPending}>
            {login.isPending ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>
      </Card>
      <p className="mt-4 text-center text-sm text-slate-700">
        New to RailLink?{' '}
        <Link to={`/register?next=${encodeURIComponent(next)}`} className="font-semibold text-brand-800 underline">
          Create an account
        </Link>
      </p>
      {import.meta.env.DEV && (
        <p className="mt-6 rounded-lg border border-slate-300 p-3 text-center text-sm text-slate-700">
          Demo: <code>user@example.com</code> / <code>user12345</code> · admin: <code>admin@example.com</code> /{' '}
          <code>admin123</code>
        </p>
      )}
    </div>
  )
}

export function RegisterPage() {
  usePageTitle('Create an account')
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const next = safeNext(params.get('next'))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState<{ email?: string; password?: string; confirm?: string }>({})

  const register = useMutation({
    mutationFn: async () => {
      await api.register(email.trim(), password)
      return api.login(email.trim(), password)
    },
    onSuccess: ({ access_token }) => {
      authStore.signIn(access_token)
      navigate(next, { replace: true })
    },
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (register.isPending) return
    const found: typeof errors = {}
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) found.email = 'Enter an email address like name@example.com'
    if (password.length < 6) found.password = 'Use at least 6 characters'
    if (confirm !== password) found.confirm = 'The two passwords do not match'
    setErrors(found)
    const firstBad = (['email', 'password', 'confirm'] as const).find((k) => found[k])
    if (firstBad) {
      document.getElementById(`register-${firstBad}`)?.focus()
      return
    }
    register.mutate()
  }

  return (
    <div className="mx-auto max-w-md">
      <PageHeader title="Create an account" back="/login" />
      <Card>
        <form onSubmit={submit} noValidate className="space-y-4">
          {register.isError && (
            <Alert kind="error">
              {register.error instanceof ApiError && register.error.status === 409
                ? 'An account with that email already exists. Try signing in.'
                : errorMessage(register.error)}
            </Alert>
          )}
          <Field
            id="register-email"
            label="Email"
            type="email"
            autoComplete="email"
            inputMode="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={errors.email}
          />
          <Field
            id="register-password"
            label="Password"
            hint="At least 6 characters."
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
          />
          <Field
            id="register-confirm"
            label="Confirm password"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            error={errors.confirm}
          />
          <Button type="submit" block busy={register.isPending}>
            {register.isPending ? 'Creating account…' : 'Create account'}
          </Button>
        </form>
      </Card>
    </div>
  )
}
