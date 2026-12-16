import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { ApiError } from '@/lib/api/client'
import { api } from '@/lib/api/endpoints'
import { useSession } from '@/lib/auth'
import { bookingHoldExpiresAt, holdStore, journeyFromTickets, useHolds, type Hold } from '@/lib/holds'
import { holdReleasePlan } from '../../../../shared/src/holds.ts'
import { serverClock } from '@/lib/serverClock'
import { useServerNow } from '@/lib/hooks'
import { useBookings } from '@/lib/queries'
import { stationLabel } from '@/lib/stations'
import { Button, cx, Dialog, SHELL_WIDTH } from '@/components/ui'
import { HoldTimer } from './HoldTimer'

/** Releases a hold at zero from the app shell, whichever screen is open. */
export function HoldWatcher() {
  const session = useSession()
  const bookings = useBookings()
  const holds = useHolds().filter((h) => h.userId === session?.userId)

  // A booking opened on another device still has hold_expires_at. Track it
  // here so the same zero-time cancel runs, using the server deadline.
  // Wait for this visit's fetch before attempting to cancel a hold.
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
        if (!booking.tickets.length) continue
        holdStore.add({
          ref: booking.booking_ref,
          userId,
          expiresAt: deadline,
          state: 'active',
          journey: journeyFromTickets(booking.tickets),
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
  const retries = useRef(new Map<string, { after: number; delay: number }>())
  const released = useRef(new Set<string>())

  useEffect(() => {
    // Expired holds left over from a closed tab were already acknowledged or
    // are no longer relevant.
    for (const hold of holdStore.all()) if (hold.state === 'expired') holdStore.remove(hold.ref)
  }, [])

  useEffect(() => {
    const ready = bookings.isFetchedAfterMount
    const searchParams = new URLSearchParams(location.search)
    for (const hold of active) {
      if (released.current.has(hold.ref)) continue
      if (location.pathname === `/checkout/${hold.ref}` && searchParams.get('session_id')) continue
      const booking = ready ? bookings.data?.find((item) => item.booking_ref === hold.ref) : undefined
      const plan = holdReleasePlan(booking, hold.expiresAt, now, ready)
      if (plan.action === 'wait') continue
      if (plan.action === 'keep') continue
      if (plan.action === 'drop') {
        retries.current.delete(hold.ref)
        holdStore.remove(hold.ref)
        setExpired((current) => (current?.ref === hold.ref ? null : current))
        continue
      }
      const retry = retries.current.get(hold.ref)
      if (retry && now < retry.after) continue
      released.current.add(hold.ref)
      api
        .cancel(hold.ref, { unpaidOnly: true })
        .then((updated) => {
          if (updated.status !== 'cancelled') {
            holdStore.remove(hold.ref)
            return
          }
          holdStore.markExpired(hold.ref)
          setExpired(hold)
        })
        .catch((error: unknown) => {
          // 409 means the booking was paid before this timer landed.
          if (error instanceof ApiError && (error.status === 409 || error.status === 400)) {
            holdStore.remove(hold.ref)
          } else {
            const delay = Math.min((retry?.delay ?? 2500) * 2, 60_000)
            retries.current.set(hold.ref, { after: serverClock.now() + delay, delay })
            released.current.delete(hold.ref)
          }
        })
        .finally(() => {
          if (!released.current.has(hold.ref)) return
          retries.current.delete(hold.ref)
          void qc.invalidateQueries({ queryKey: ['bookings'] })
          const scheduleIds = hold.journey.legs?.map((leg) => leg.scheduleId) ?? [hold.journey.scheduleId]
          for (const sid of new Set(scheduleIds)) {
            void qc.invalidateQueries({ queryKey: ['seats', sid] })
          }
          void qc.invalidateQueries({ queryKey: ['journeys'] })
        })
    }
  }, [active, now, qc, bookings.data, bookings.isFetchedAfterMount, location.pathname, location.search])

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
