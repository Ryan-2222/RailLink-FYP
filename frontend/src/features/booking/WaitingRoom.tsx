import { useEffect, useState } from 'react'
import { api } from '@/lib/api/endpoints'
import type { WaitingRoomStatus } from '@/lib/api/types'
import { admission } from '@/lib/admission'
import { waitingText, watchWaitingRoom } from '../../../../shared/src/waitingRoom.ts'
import { usePageTitle } from '@/lib/hooks'
import { Alert, Button, Card, PageHeader } from '@/components/ui'
import type { Journey } from '@/lib/holds'
import { JourneySummary } from './JourneySummary'

export function WaitingRoom({ journey, onAdmitted }: { journey: Journey; onAdmitted: () => void }) {
  usePageTitle('Waiting room')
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

        {!status && (
          <Button className="mt-4" block busy={joining} onClick={join}>
            Join the queue
          </Button>
        )}

        {status && !status.admitted && (
          <p role="status" className="mt-4 font-medium text-slate-900">
            {waitingText(status)}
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
