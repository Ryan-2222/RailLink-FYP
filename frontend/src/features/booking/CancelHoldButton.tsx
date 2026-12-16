import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { ApiError, errorMessage, isOfflineError } from '@/lib/api/client'
import { api } from '@/lib/api/endpoints'
import type { Booking } from '@/lib/api/types'
import { useSession } from '@/lib/auth'
import { holdStore } from '@/lib/holds'
import { keys } from '@/lib/queries'
import { toast } from '@/lib/toast'
import { Alert, Button, Dialog } from '@/components/ui'

/**
 * Lets the signed-in passenger drop an unpaid hold.
 * The server frees the seats, and sending the request twice is safe.
 */
export function CancelHoldButton({
  bookingRef,
  disabled = false,
  block = false,
  className,
  onBusyChange,
  onDone,
}: {
  bookingRef: string
  disabled?: boolean
  block?: boolean
  className?: string
  /** Pay must stay disabled while this request is in flight. */
  onBusyChange?: (busy: boolean) => void
  onDone?: () => void
}) {
  const session = useSession()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const running = useRef(false)

  const close = () => {
    if (busy) return
    setOpen(false)
  }

  const release = () => {
    if (running.current) return
    running.current = true
    setBusy(true)
    onBusyChange?.(true)
    setError(null)
    api
      .cancel(bookingRef, { unpaidOnly: true })
      .then((booking) => {
        holdStore.remove(bookingRef)
        if (session) {
          qc.setQueryData<Booking[]>(keys.bookings(session.userId), (list) =>
            list?.map((item) => (item.booking_ref === booking.booking_ref ? booking : item)),
          )
        }
        // Seat maps and search results still count this hold until refreshed.
        void qc.invalidateQueries({ queryKey: ['bookings'] })
        void qc.invalidateQueries({ queryKey: ['journeys'] })
        void qc.invalidateQueries({ queryKey: ['seats'] })
        toast.success('Hold cancelled. The seats are free for other passengers.')
        setOpen(false)
        onDone?.()
      })
      .catch((caught: unknown) => {
        setError(cancelHoldError(caught))
      })
      .finally(() => {
        running.current = false
        setBusy(false)
        onBusyChange?.(false)
      })
  }

  return (
    <>
      <Button
        variant="danger"
        block={block}
        className={className}
        disabled={disabled || busy}
        onClick={() => {
          setError(null)
          setOpen(true)
        }}
      >
        Cancel hold
      </Button>
      <Dialog
        open={open}
        title="Cancel this hold?"
        dismissible={!busy}
        onClose={close}
        actions={
          <>
            <Button variant="secondary" disabled={busy} onClick={close} autoFocus>
              Keep my hold
            </Button>
            <Button variant="danger" busy={busy} onClick={release}>
              Cancel hold
            </Button>
          </>
        }
      >
        {error && (
          <div className="mb-3">
            <Alert kind="error" title="The hold was not cancelled">
              {error}
            </Alert>
          </div>
        )}
        <p>The seats will be free for other passengers straight away. You have not been charged.</p>
      </Dialog>
    </>
  )
}

function cancelHoldError(error: unknown): string {
  if (isOfflineError(error)) {
    return 'You are offline, so nothing was changed. Your seats are still held.'
  }
  if (error instanceof ApiError && error.status === 404) {
    return 'That hold could not be found on your account. It may already have been released.'
  }
  if (error instanceof ApiError && (error.status === 400 || error.status === 409)) {
    return 'Only an unpaid hold can be cancelled. If you already paid, the seats stay booked.'
  }
  if (error instanceof ApiError) return errorMessage(error)
  return 'Something went wrong. Please try again in a moment.'
}
