import { createMachine, newIdempotencyKey, type Snapshot } from './fsm'
import type { Booking } from './types'

/** Named passengers on one booking. Search can show 0, but a hold is 1 to 9. */
export const MAX_PASSENGERS = 9

/* ------------------------------------------------------------------ */
/* Seat selection: passengers -> seats -> holding -> held              */
/* ------------------------------------------------------------------ */

export type SelectState = 'passengers' | 'seats' | 'holding' | 'held'

export interface SelectContext {
  passengers: string[]
  seats: string[]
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
  | { type: 'HOLD_FAILED'; message: string; conflicts?: string[] }
  | { type: 'DISMISS' }

type SelectSnapshot = Snapshot<SelectState, SelectContext>
const to = (value: SelectState, context: SelectContext): SelectSnapshot => ({ value, context })

export function initialSelect(passengers: string[] = ['']): SelectSnapshot {
  return to('passengers', {
    passengers,
    seats: [],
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

/** Seat numbers quoted in a 409 from the booking API, e.g. ['01A', '02C']. */
export function conflictSeats(message: string): string[] {
  return [...message.matchAll(/'(\d+[A-Z])'/g)].map((match) => match[1] ?? '')
}

const editPassengers = {
  SET_NAME: (context: SelectContext, event: { index: number; name: string }) =>
    to('passengers', {
      ...context,
      error: null,
      passengers: context.passengers.map((name, index) => (index === event.index ? event.name : name)),
    }),
  ADD_PASSENGER: (context: SelectContext, event: { name?: string }) => {
    if (context.passengers.length >= MAX_PASSENGERS) return null
    if (event.name && context.passengers.some((name) => name.trim().toLowerCase() === event.name!.toLowerCase())) return null
    // A picked saved passenger fills the first empty row before adding one.
    const empty = event.name ? context.passengers.findIndex((name) => !name.trim()) : -1
    const passengers =
      empty >= 0
        ? context.passengers.map((name, index) => (index === empty ? event.name! : name))
        : [...context.passengers, event.name ?? '']
    return to('passengers', { ...context, error: null, passengers })
  },
  REMOVE_PASSENGER: (context: SelectContext, event: { index: number }) => {
    if (context.passengers.length <= 1) return null
    const passengers = context.passengers.filter((_, index) => index !== event.index)
    return to('passengers', { ...context, passengers, seats: context.seats.slice(0, passengers.length) })
  },
}

export const selectMachine = createMachine<SelectState, SelectContext, SelectEvent>({
  passengers: {
    ...editPassengers,
    NEXT: (context) => {
      if (passengerProblems(context.passengers).some(Boolean)) {
        return to('passengers', { ...context, error: 'Check the passenger names below' })
      }
      return to('seats', {
        ...context,
        error: null,
        passengers: context.passengers.map((name) => name.trim()),
        seats: context.seats.slice(0, context.passengers.length),
      })
    },
  },

  seats: {
    BACK: (context) => to('passengers', { ...context, error: null, notice: null }),
    TOGGLE_SEAT: (context, event) => {
      const conflicts = context.conflicts.filter((seat) => seat !== event.seatNo)
      if (context.seats.includes(event.seatNo)) {
        return to('seats', { ...context, conflicts, notice: null, seats: context.seats.filter((seat) => seat !== event.seatNo) })
      }
      if (context.seats.length < context.passengers.length) {
        return to('seats', { ...context, conflicts, notice: null, seats: [...context.seats, event.seatNo] })
      }
      // One passenger: tapping another seat moves the selection.
      if (context.passengers.length === 1) {
        return to('seats', { ...context, conflicts, notice: null, seats: [event.seatNo] })
      }
      return to('seats', {
        ...context,
        notice: `All ${context.passengers.length} seats are chosen. Tap a green seat to free it first.`,
      })
    },
    SEATS_TAKEN: (context, event) => {
      const lost = context.seats.filter((seat) => event.taken.includes(seat))
      if (lost.length === 0) return null
      return to('seats', {
        ...context,
        seats: context.seats.filter((seat) => !lost.includes(seat)),
        notice: `Someone just booked ${lost.join(', ')}. Please choose again.`,
      })
    },
    SUBMIT: (context) => {
      if (context.seats.length !== context.passengers.length) {
        return to('seats', {
          ...context,
          notice: `Choose ${context.passengers.length - context.seats.length} more seat(s).`,
        })
      }
      return to('holding', { ...context, error: null, notice: null, conflicts: [] })
    },
    DISMISS: (context) => to('seats', { ...context, error: null, notice: null }),
  },

  // No user events here: repeated taps on "Hold seats" do nothing.
  holding: {
    HOLD_OK: (context, event) => to('held', { ...context, booking: event.booking, sentAt: event.sentAt }),
    HOLD_FAILED: (context, event) => {
      const conflicts = event.conflicts ?? []
      return to('seats', {
        ...context,
        error: event.message,
        conflicts,
        seats: context.seats.filter((seat) => !conflicts.includes(seat)),
        // A refused request is finished, so the next try is a new request.
        idempotencyKey: newIdempotencyKey(),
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

type CheckoutSnapshot = Snapshot<CheckoutState, CheckoutContext>
const go = (value: CheckoutState, context: CheckoutContext): CheckoutSnapshot => ({ value, context })

export function initialCheckout(ref: string, expired: boolean, returning = false): CheckoutSnapshot {
  return go(expired && !returning ? 'expired' : 'held', {
    ref,
    error: null,
    payKey: newIdempotencyKey(),
    deadlinePassed: expired,
  })
}

export const checkoutMachine = createMachine<CheckoutState, CheckoutContext, CheckoutEvent>({
  held: {
    PAY: (context) => go('paying', { ...context, error: null }),
    CANCEL: (context) => go('cancelling', { ...context, error: null }),
    EXPIRE: (context) => go('expired', { ...context, deadlinePassed: true }),
  },
  paying: {
    PAY_OK: (context) => go('paid', context),
    PAY_FAILED: (context, event) =>
      event.holdGone || context.deadlinePassed
        ? go('expired', { ...context, error: event.message })
        : go('held', { ...context, error: event.message }),
    EXPIRE: (context) => go('paying', { ...context, deadlinePassed: true }),
  },
  cancelling: {
    CANCEL_OK: (context) => go('cancelled', context),
    CANCEL_FAILED: (context, event) =>
      context.deadlinePassed ? go('expired', context) : go('held', { ...context, error: event.message }),
    EXPIRE: (context) => go('cancelling', { ...context, deadlinePassed: true }),
  },
  paid: {},
  cancelled: {},
  expired: {},
})
