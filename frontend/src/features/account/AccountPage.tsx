import { useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { authStore, useSession } from '@/lib/auth'
import { holdStore } from '@/lib/holds'
import { usePageTitle, useServerNow } from '@/lib/hooks'
import { useAddPassenger, useRemovePassenger, useSavedPassengers } from '@/lib/queries'
import { clearPersistedCache } from '@/lib/queryClient'
import { serverClock } from '@/lib/serverClock'
import { wallet } from '@/lib/wallet'
import { TrashIcon } from '@/components/icons'
import { Button, Card, Dialog, Field, PageHeader, SectionTitle } from '@/components/ui'

export function AccountPage() {
  usePageTitle('Account')
  const session = useSession()!
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [confirmOut, setConfirmOut] = useState(false)

  const signOut = async () => {
    setConfirmOut(false)
    await wallet.removeUser(session.userId)
    holdStore.removeUser(session.userId)
    authStore.signOut()
    await clearPersistedCache()
    qc.clear()
    navigate('/', { replace: true })
  }

  return (
    <>
      <PageHeader title="Account" subtitle={session.email} />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <SavedPassengers />

        <div className="space-y-4">
          <Card as="section">
            <SectionTitle>Sign out</SectionTitle>
            <p className="mb-3 text-sm text-slate-700">Signing out removes your saved tickets and search data from this device.</p>
            <Button variant="danger" onClick={() => setConfirmOut(true)}>
              Sign out
            </Button>
          </Card>

          {import.meta.env.DEV && <DeveloperPanel />}
        </div>
      </div>

      <Dialog
        open={confirmOut}
        title="Sign out of RailLink?"
        onClose={() => setConfirmOut(false)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setConfirmOut(false)} autoFocus>
              Stay signed in
            </Button>
            <Button variant="danger" onClick={signOut}>
              Sign out
            </Button>
          </>
        }
      >
        <p>Your paid tickets will no longer open offline on this device until you sign in again with a connection.</p>
      </Dialog>
    </>
  )
}

function SavedPassengers() {
  const passengers = useSavedPassengers()
  const add = useAddPassenger()
  const remove = useRemovePassenger()
  const [name, setName] = useState('')
  const [error, setError] = useState<string>()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return setError('Enter a name')
    setError(undefined)
    add.mutate({ name: trimmed })
    setName('')
  }

  return (
    <Card as="section">
      <SectionTitle>Saved passengers</SectionTitle>
      {passengers.data?.length ? (
        <ul className="mb-4 divide-y divide-slate-200">
          {passengers.data.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-1">
              <span className="min-w-0 break-words">{p.name}</span>
              <button
                type="button"
                onClick={() => remove.mutate(p.id)}
                className="tap inline-flex shrink-0 items-center justify-center rounded-lg text-red-700 hover:bg-red-50"
              >
                <TrashIcon className="size-5" />
                <span className="sr-only">Remove {p.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mb-4 text-sm text-slate-600">People you book for are listed here so you can pick them next time.</p>
      )}
      <form onSubmit={submit} noValidate className="flex max-w-xl items-end gap-2">
        <Field className="flex-1" label="Add a passenger" value={name} onChange={(e) => setName(e.target.value)} error={error} maxLength={128} />
        <Button type="submit" variant="secondary">
          Add
        </Button>
      </form>
    </Card>
  )
}

function DeveloperPanel() {
  useServerNow()
  const uncertainty = serverClock.uncertainty()
  return (
    <Card as="section">
      <SectionTitle>Developer</SectionTitle>
      <p className="text-sm text-slate-700">
        Server clock offset {Math.round(serverClock.offset())} ms
        {uncertainty !== null && ` ± ${Math.round(uncertainty)} ms`}
      </p>
      <a href="/dev/seat-map" className="mt-2 inline-block font-semibold text-brand-800 underline">
        Seat layout preview (2+2, 2+3, business)
      </a>
    </Card>
  )
}
