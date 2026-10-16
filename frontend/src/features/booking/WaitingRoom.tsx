import { useEffect, useState } from 'react'
import { api } from '@/lib/api/endpoints'
import type { WaitingRoomStatus } from '@/lib/api/types'
import { admission } from '@/lib/admission'
import { errorMessage } from '@/lib/api/client'
import { usePageTitle } from '@/lib/hooks'
import { Alert, Button, Card, PageHeader } from '@/components/ui'
import type { Journey } from '@/lib/holds'
import { JourneySummary } from './JourneySummary'

function remember(result: WaitingRoomStatus) {
  if (result.admitted && result.token) admission.set(result.token, result.expires_at)
  if (result.bypass) admission.clear()
}

export function WaitingRoom({ journey, onAdmitted }: { journey: Journey; onAdmitted: () => void }) {
  usePageTitle('Waiting room')
  const [status, setStatus] = useState<WaitingRoomStatus | null>(null)
  const [joined, setJoined] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!joined || status?.admitted) return
    const timer = window.setInterval(() => {
      api
        .waitingRoom()
        .then((result) => {
          remember(result)
          setStatus(result)
        })
        .catch((reason: unknown) => setError(errorMessage(reason)))
    }, 1000)
    return () => window.clearInterval(timer)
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
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Waiting room" subtitle="We'll let you in when it is your turn to book." back />
      <div className="mb-4">
        <JourneySummary journey={journey} />
      </div>
      <Card>
        <p className="text-slate-700">
          A lot of people are booking at once. Join the queue so the train is not overwhelmed. Your place is kept in
          the order you arrived.
        </p>

        {error && (
          <div className="mt-4">
            <Alert kind="error">{error}</Alert>
          </div>
        )}

        {!joined && (
          <Button className="mt-4" block busy={busy} onClick={join}>
            Join the queue
          </Button>
        )}

        {joined && status && !status.admitted && (
          <p role="status" className="mt-4 font-medium text-slate-900">
            {waitingText}
          </p>
        )}

        {status?.admitted && (
          <>
            <p role="status" className="mt-4 font-medium text-green-900">
              You are in. Choose your passengers and seats before the place expires.
            </p>
            <Button className="mt-4" block onClick={onAdmitted}>
              Choose passengers
            </Button>
          </>
        )}
      </Card>
    </div>
  )
}
