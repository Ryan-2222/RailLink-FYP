import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { api } from '@/lib/api/endpoints'
import { useSession } from '@/lib/auth'
import { holdStore, useHolds, type Hold } from '@/lib/holds'
import { useServerNow } from '@/lib/hooks'
import { Button, Dialog } from '@/components/ui'
import { HoldTimer } from './HoldTimer'

/**
 * Lives in the app shell, so a hold expires on time whichever screen is open.
 * At zero it releases the seats (the server would also do it lazily), shows
 * a dialog, and sends the user back to the home screen.
 */
export function HoldWatcher() {
  const session = useSession()
  const holds = useHolds().filter((h) => h.userId === session?.userId)
  const active = holds.filter((h) => h.state === 'active')
  const now = useServerNow(active.length > 0)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const location = useLocation()
  const [expired, setExpired] = useState<Hold | null>(null)
  const released = useRef(new Set<string>())

  useEffect(() => {
    // Expired holds left over from a closed tab were already acknowledged or
    // are no longer relevant.
    for (const hold of holdStore.all()) if (hold.state === 'expired') holdStore.remove(hold.ref)
  }, [])

  useEffect(() => {
    for (const hold of active) {
      if (hold.expiresAt > now || released.current.has(hold.ref)) continue
      released.current.add(hold.ref)
      holdStore.markExpired(hold.ref)
      setExpired(hold)
      api
        .cancel(hold.ref)
        .catch(() => {
          // Already paid, already expired, or offline: the server's own
          // expiry covers the last two.
        })
        .finally(() => {
          void qc.invalidateQueries({ queryKey: ['bookings'] })
          void qc.invalidateQueries({ queryKey: ['seats', hold.journey.scheduleId] })
          void qc.invalidateQueries({ queryKey: ['journeys'] })
        })
    }
  }, [active, now, qc])

  const acknowledge = () => {
    if (expired) holdStore.remove(expired.ref)
    setExpired(null)
    navigate('/', { replace: true })
  }

  const soonest = [...active].sort((a, b) => a.expiresAt - b.expiresAt)[0]
  const onCheckout = soonest && location.pathname === `/checkout/${soonest.ref}`

  return (
    <>
      {soonest && !onCheckout && (
        <div className="border-b border-amber-300 bg-amber-50">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-2 text-sm">
            <p className="text-amber-950">
              <span className="font-semibold">Seats on hold</span> for {soonest.journey.trainCode} ·{' '}
              <HoldTimer expiresAt={soonest.expiresAt} compact />
            </p>
            <Link
              to={`/checkout/${soonest.ref}`}
              className="tap inline-flex items-center rounded-lg px-3 font-semibold text-brand-800 underline underline-offset-2"
            >
              Pay now
            </Link>
          </div>
        </div>
      )}
      <Dialog
        open={expired !== null}
        role="alertdialog"
        dismissible={false}
        title="Your hold has ended"
        onClose={acknowledge}
        actions={
          <Button onClick={acknowledge} autoFocus>
            Back to search
          </Button>
        }
      >
        <p>
          The seats on {expired?.journey.trainCode} ({expired?.journey.origin} to {expired?.journey.destination}) were held
          for you but not paid in time, so they have been released for other passengers. Nothing was charged.
        </p>
      </Dialog>
    </>
  )
}
