import { createMachine, newIdempotencyKey, type Snapshot } from '@/lib/fsm'
import type { Booking } from '@/lib/api/types'

export const MAX_PASSENGERS = 5

/* ------------------------------------------------------------------ */
/* Seat selection: passengers -> seats -> holding -> held              */
/* ------------------------------------------------------------------ */

export type SelectState = 'passengers' | 'seats' | 'seats2' | 'holding' | 'held'

export interface SelectContext {
  passengers: string[]
  seats: string[]
  /** Seats on the second train. Empty for a direct journey. */
  seats2: string[]
  twoLegs: boolean
  error: string | null
  notice: string | null
  /** Seats the server refused on the last attempt, highlighted on the map. */
  conflicts: string[]
  idempotencyKey: string
  booking: Booking | null
  sentAt: number
}

export type SelectEvent =
  | { type: 'SET_NAME'; index: number; name: string }
  | { type: 'ADD_PASSENGER'; name?: string }
  | { type: 'REMOVE_PASSENGER'; index: number }
  | { type: 'NEXT' }
  | { type: 'BACK' }
  | { type: 'TOGGLE_SEAT'; seatNo: string }
  | { type: 'SEATS_TAKEN'; taken: string[] }
  | { type: 'SUBMIT' }
  | { type: 'HOLD_OK'; booking: Booking; sentAt: number }
  | { type: 'HOLD_FAILED'; message: string; conflicts?: string[]; leg?: 1 | 2 }
  | { type: 'DISMISS' }

type S = Snapshot<SelectState, SelectContext>
const to = (value: SelectState, context: SelectContext): S => ({ value, context })

export function initialSelect(passengers: string[] = [''], twoLegs = false): S {
  return to('passengers', {
    passengers,
    seats: [],
    seats2: [],
    twoLegs,
    error: null,
    notice: null,
    conflicts: [],
    idempotencyKey: newIdempotencyKey(),
    booking: null,
    sentAt: 0,
  })
}

export function passengerProblems(passengers: string[]): string[] {
  return passengers.map((name) => {
    const trimmed = name.trim()
    if (!trimmed) return 'Enter the passenger’s full name'
    if (trimmed.length > 128) return 'Name must be 128 characters or fewer'
    return ''
  })
}

const editPassengers = {
  SET_NAME: (c: SelectContext, e: { index: number; name: string }) =>
    to('passengers', {
      ...c,
      error: null,
      passengers: c.passengers.map((n, i) => (i === e.index ? e.name : n)),
    }),
  ADD_PASSENGER: (c: SelectContext, e: { name?: string }) => {
    if (c.passengers.length >= MAX_PASSENGERS) return null
    if (e.name && c.passengers.some((n) => n.trim().toLowerCase() === e.name!.toLowerCase())) return null
    // A picked saved passenger fills the first empty row before adding one.
    const empty = e.name ? c.passengers.findIndex((n) => !n.trim()) : -1
    const passengers =
      empty >= 0 ? c.passengers.map((n, i) => (i === empty ? e.name! : n)) : [...c.passengers, e.name ?? '']
    return to('passengers', { ...c, error: null, passengers })
  },
  REMOVE_PASSENGER: (c: SelectContext, e: { index: number }) => {
    if (c.passengers.length <= 1) return null
    const passengers = c.passengers.filter((_, i) => i !== e.index)
    return to('passengers', {
      ...c,
      passengers,
      seats: c.seats.slice(0, passengers.length),
      seats2: c.seats2.slice(0, passengers.length),
    })
  },
}

function takeSeat(chosen: string[], seatNo: string, needed: number): { chosen: string[]; notice: string | null } {
  if (chosen.includes(seatNo)) return { chosen: chosen.filter((seat) => seat !== seatNo), notice: null }
  if (chosen.length < needed) return { chosen: [...chosen, seatNo], notice: null }
  if (needed === 1) return { chosen: [seatNo], notice: null }
  return { chosen, notice: `All ${needed} seats are chosen. Tap a green seat to free it first.` }
}

export const selectMachine = createMachine<SelectState, SelectContext, SelectEvent>({
  passengers: {
    ...editPassengers,
    NEXT: (c) => {
      if (passengerProblems(c.passengers).some(Boolean)) {
        return to('passengers', { ...c, error: 'Check the passenger names below' })
      }
      return to('seats', {
        ...c,
        error: null,
        passengers: c.passengers.map((n) => n.trim()),
        seats: c.seats.slice(0, c.passengers.length),
        seats2: c.seats2.slice(0, c.passengers.length),
      })
    },
  },

  seats: {
    BACK: (c) => to('passengers', { ...c, error: null, notice: null }),
    TOGGLE_SEAT: (c, e) => {
      const conflicts = c.conflicts.filter((s) => s !== e.seatNo)
      const next = takeSeat(c.seats, e.seatNo, c.passengers.length)
      return to('seats', { ...c, conflicts, notice: next.notice, seats: next.chosen })
    },
    SEATS_TAKEN: (c, e) => {
      const lost = c.seats.filter((s) => e.taken.includes(s))
      if (lost.length === 0) return null
      return to('seats', {
        ...c,
        seats: c.seats.filter((s) => !lost.includes(s)),
        notice: `Someone just booked ${lost.join(', ')}. Please choose again.`,
      })
    },
    SUBMIT: (c) => {
      if (c.seats.length !== c.passengers.length) {
        return to('seats', {
          ...c,
          notice: `Choose ${c.passengers.length - c.seats.length} more seat(s).`,
        })
      }
      if (c.twoLegs) return to('seats2', { ...c, error: null, notice: null, conflicts: [] })
      return to('holding', { ...c, error: null, notice: null, conflicts: [] })
    },
    DISMISS: (c) => to('seats', { ...c, error: null, notice: null }),
  },

  seats2: {
    BACK: (c) => to('seats', { ...c, error: null, notice: null, conflicts: [] }),
    TOGGLE_SEAT: (c, e) => {
      const conflicts = c.conflicts.filter((s) => s !== e.seatNo)
      const next = takeSeat(c.seats2, e.seatNo, c.passengers.length)
      return to('seats2', { ...c, conflicts, notice: next.notice, seats2: next.chosen })
    },
    SEATS_TAKEN: (c, e) => {
      const lost = c.seats2.filter((s) => e.taken.includes(s))
      if (lost.length === 0) return null
      return to('seats2', {
        ...c,
        seats2: c.seats2.filter((s) => !lost.includes(s)),
        notice: `Someone just booked ${lost.join(', ')}. Please choose again.`,
      })
    },
    SUBMIT: (c) => {
      if (c.seats2.length !== c.passengers.length) {
        return to('seats2', {
          ...c,
          notice: `Choose ${c.passengers.length - c.seats2.length} more seat(s).`,
        })
      }
      return to('holding', { ...c, error: null, notice: null, conflicts: [] })
    },
    DISMISS: (c) => to('seats2', { ...c, error: null, notice: null }),
  },

  // No user events here: repeated taps on "Hold seats" do nothing.
  holding: {
    HOLD_OK: (c, e) => to('held', { ...c, booking: e.booking, sentAt: e.sentAt }),
    HOLD_FAILED: (c, e) => {
      const conflicts = e.conflicts ?? []
      const fresh = newIdempotencyKey()
      if (e.leg === 2) {
        return to('seats2', {
          ...c,
          error: e.message,
          conflicts,
          seats2: c.seats2.filter((s) => !conflicts.includes(s)),
          idempotencyKey: fresh,
        })
      }
      return to('seats', {
        ...c,
        error: e.message,
        conflicts,
        seats: c.seats.filter((s) => !conflicts.includes(s)),
        // A refused request is finished, so the next try is a new request.
        idempotencyKey: fresh,
      })
    },
  },

  held: {},
})

/* ------------------------------------------------------------------ */
/* Checkout: held -> paying -> paid, or cancelled / expired            */
/* ------------------------------------------------------------------ */

export type CheckoutState = 'held' | 'paying' | 'cancelling' | 'paid' | 'cancelled' | 'expired'

export interface CheckoutContext {
  ref: string
  error: string | null
  payKey: string
  /** The countdown hit zero while a request was in flight; the server decides. */
  deadlinePassed: boolean
}

export type CheckoutEvent =
  | { type: 'PAY' }
  | { type: 'PAY_OK' }
  | { type: 'PAY_FAILED'; message: string; holdGone?: boolean }
  | { type: 'CANCEL' }
  | { type: 'CANCEL_OK' }
  | { type: 'CANCEL_FAILED'; message: string }
  | { type: 'EXPIRE' }

type CS = Snapshot<CheckoutState, CheckoutContext>
const go = (value: CheckoutState, context: CheckoutContext): CS => ({ value, context })

export function initialCheckout(ref: string, expired: boolean): CS {
  return go(expired ? 'expired' : 'held', {
    ref,
    error: null,
    payKey: newIdempotencyKey(),
    deadlinePassed: expired,
  })
}

export const checkoutMachine = createMachine<CheckoutState, CheckoutContext, CheckoutEvent>({
  held: {
    PAY: (c) => go('paying', { ...c, error: null }),
    CANCEL: (c) => go('cancelling', { ...c, error: null }),
    EXPIRE: (c) => go('expired', { ...c, deadlinePassed: true }),
  },
  paying: {
    PAY_OK: (c) => go('paid', c),
    PAY_FAILED: (c, e) =>
      e.holdGone || c.deadlinePassed ? go('expired', { ...c, error: e.message }) : go('held', { ...c, error: e.message }),
    EXPIRE: (c) => go('paying', { ...c, deadlinePassed: true }),
  },
  cancelling: {
    CANCEL_OK: (c) => go('cancelled', c),
    CANCEL_FAILED: (c, e) =>
      c.deadlinePassed ? go('expired', c) : go('held', { ...c, error: e.message }),
    EXPIRE: (c) => go('cancelling', { ...c, deadlinePassed: true }),
  },
  paid: {},
  cancelled: {},
  expired: {},
})
