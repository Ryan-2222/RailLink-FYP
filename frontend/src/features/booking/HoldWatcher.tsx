import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { api } from '@/lib/api/endpoints'
import { useSession } from '@/lib/auth'
import { bookingHoldExpiresAt, holdStore, useHolds, type Hold } from '@/lib/holds'
import { useServerNow } from '@/lib/hooks'
import { useBookings } from '@/lib/queries'
import { stationLabel } from '@/lib/stations'
import { Button, cx, Dialog, SHELL_WIDTH } from '@/components/ui'
import { HoldTimer } from './HoldTimer'

/**
 * Lives in the app shell, so a hold expires on time whichever screen is open.
 * At zero it releases the seats (the server would also do it lazily), shows
 * a dialog, and sends the user back to the home screen.
 */
export function HoldWatcher() {
  const session = useSession()
  const bookings = useBookings()
  const holds = useHolds().filter((h) => h.userId === session?.userId)

  // A booking opened on another device still has hold_expires_at. Track it
  // here so the same zero-time cancel runs, using the server deadline.
  // Wait for this visit's fetch so a saved offline copy cannot cancel a hold.
  useEffect(() => {
    const userId = session?.userId
    if (userId === undefined || !bookings.isFetchedAfterMount || !bookings.data) return
    for (const booking of bookings.data) {
      const deadline = bookingHoldExpiresAt(booking)
      const existing = holdStore.get(booking.booking_ref)
      if (deadline === null) {
        if (existing && booking.status !== 'reserved') holdStore.remove(booking.booking_ref)
        continue
      }
      if (!existing) {
        const first = booking.tickets[0]
        if (!first) continue
        holdStore.add({
          ref: booking.booking_ref,
          userId,
          expiresAt: deadline,
          state: 'active',
          journey: {
            scheduleId: first.schedule_id,
            trainCode: first.train_code,
            serviceDate: first.service_date,
            boardStationId: 0,
            alightStationId: 0,
            origin: first.origin,
            destination: first.destination,
            departAt: first.depart_at,
            arriveAt: first.arrive_at,
          },
        })
      } else if (existing.state === 'active' && existing.expiresAt !== deadline) {
        holdStore.add({ ...existing, expiresAt: deadline })
      }
    }
  }, [bookings.data, bookings.isFetchedAfterMount, session?.userId])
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
      const fresh = bookings.isFetchedAfterMount ? bookings.data : undefined
      const booking = fresh?.find((item) => item.booking_ref === hold.ref)
      const deadline = (booking && bookingHoldExpiresAt(booking)) ?? hold.expiresAt
      if (deadline > now || released.current.has(hold.ref)) continue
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
  }, [active, now, qc, bookings.data, bookings.isFetchedAfterMount])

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
        <div className="border-b border-amber-300 bg-amber-50 print:hidden">
          <div className={cx(SHELL_WIDTH, 'flex items-center justify-between gap-3 py-2 text-sm')}>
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
        title="Hold expired"
        onClose={acknowledge}
        actions={
          <Button onClick={acknowledge} autoFocus>
            Back to search
          </Button>
        }
      >
        <p>
          The hold on {expired?.journey.trainCode} ({stationLabel(expired?.journey.origin)} to{' '}
          {stationLabel(expired?.journey.destination)}) has expired. Those seats may be gone. Nothing was charged.
        </p>
      </Dialog>
    </>
  )
}
