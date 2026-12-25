import { ApiError, errorMessage, isOfflineError } from './apiClient'
import { createMachine, newIdempotencyKey, type MachineConfig, type Snapshot } from './fsm'
import { MAX_PASSENGERS } from './journey'
import type { Booking } from './types'

export { MAX_PASSENGERS }

/** A transfer adds a second selection step before a single hold request. */
type SeatStep = 'seats' | 'seats2'
type SelectState = 'passengers' | SeatStep | 'holding' | 'held'

interface SelectContext {
  passengers: string[]
  seats: string[]
  /** Seats on the connecting train, in the same passenger order as the first train. */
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

interface HoldFailure {
  type: 'HOLD_FAILED'
  message: string
  conflicts?: string[]
  leg?: 1 | 2
}

type SelectEvent =
  | { type: 'SET_NAME'; index: number; name: string }
  | { type: 'ADD_PASSENGER'; name?: string }
  | { type: 'REMOVE_PASSENGER'; index: number }
  | { type: 'NEXT' }
  | { type: 'BACK' }
  | { type: 'TOGGLE_SEAT'; seatNo: string }
  | { type: 'SEATS_TAKEN'; taken: string[] }
  | { type: 'SUBMIT' }
  | { type: 'HOLD_OK'; booking: Booking; sentAt: number }
  | HoldFailure
  | { type: 'DISMISS' }

type SelectSnapshot = Snapshot<SelectState, SelectContext>
const to = (value: SelectState, context: SelectContext): SelectSnapshot => ({ value, context })

export function initialSelect(passengers: string[] = [''], twoLegs = false): SelectSnapshot {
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

/** Seat numbers quoted in a 409 from the booking API, e.g. ['01A', '02C']. */
export function conflictSeats(message: string): string[] {
  return [...message.matchAll(/'(\d+[A-Z])'/g)].map((match) => match[1] ?? '')
}

/** Both clients return to the affected seat map without clearing seats on the other train. */
export function holdFailure(error: unknown, secondTrainCode?: string): HoldFailure {
  if (error instanceof ApiError && (error.status === 409 || error.code === 'seat_taken')) {
    // The API appends the train code in parentheses. Matching the whole code
    // prevents a conflict on G6123 from being mistaken for one on G612.
    const onSecond = secondTrainCode && error.message.includes(`(${secondTrainCode})`)
    return {
      type: 'HOLD_FAILED',
      leg: onSecond ? 2 : 1,
      conflicts: error.seats.length ? error.seats : conflictSeats(error.message),
      message: 'Some seats were taken by someone else a moment ago. Please choose again.',
    }
  }

  // A connection can fail after the server has placed the hold.
  return {
    type: 'HOLD_FAILED',
    leg: secondTrainCode ? 2 : 1,
    message: isOfflineError(error)
      ? 'We could not confirm the hold. Check My orders before trying again.'
      : errorMessage(error),
  }
}

function passengerIndex(passengers: string[], name: string) {
  const target = name.trim().toLowerCase()
  return passengers.findIndex((value) => value.trim().toLowerCase() === target)
}

/** A saved name can fill an existing blank even when all nine rows are visible. */
export function savedPassengerAction(passengers: string[], name: string) {
  const index = passengerIndex(passengers, name)
  const added = index >= 0
  const hasBlankRow = passengers.some((value) => !value.trim())
  const disabled = !added && passengers.length >= MAX_PASSENGERS && !hasBlankRow

  let event: SelectEvent
  if (!added) {
    event = { type: 'ADD_PASSENGER', name }
  } else if (passengers.length === 1) {
    // The form always keeps one editable row, even when the last name is deselected.
    event = { type: 'SET_NAME', index, name: '' }
  } else {
    event = { type: 'REMOVE_PASSENGER', index }
  }
  return { added, disabled, event }
}

const editPassengers = {
  SET_NAME: (context: SelectContext, event: { index: number; name: string }) =>
    to('passengers', {
      ...context,
      error: null,
      passengers: context.passengers.map((name, index) => (index === event.index ? event.name : name)),
    }),
  ADD_PASSENGER: (context: SelectContext, event: { name?: string }) => {
    const name = event.name?.trim() ?? ''
    if (name && passengerIndex(context.passengers, name) >= 0) return null

    // Search preallocates rows for the party. A saved name fills a blank row first.
    const emptyRow = name ? context.passengers.findIndex((value) => !value.trim()) : -1
    const passengers = [...context.passengers]
    if (emptyRow >= 0) {
      passengers[emptyRow] = name
    } else {
      if (passengers.length >= MAX_PASSENGERS) return null
      passengers.push(name)
    }
    return to('passengers', { ...context, error: null, passengers })
  },
  REMOVE_PASSENGER: (context: SelectContext, event: { index: number }) => {
    if (context.passengers.length <= 1) return null
    // The API pairs names and seats by index on both trains.
    const keep = (_: string, index: number) => index !== event.index
    return to('passengers', {
      ...context,
      passengers: context.passengers.filter(keep),
      seats: context.seats.filter(keep),
      seats2: context.seats2.filter(keep),
    })
  },
}

type SelectionHandlers = MachineConfig<SelectState, SelectContext, SelectEvent>

/** Each step changes only its train's seats, even if both trains use the same seat numbers. */
function chooseSeats(step: SeatStep): SelectionHandlers[SeatStep] {
  return {
    BACK: (context) =>
      step === 'seats2'
        ? to('seats', { ...context, error: null, notice: null, conflicts: [] })
        : to('passengers', { ...context, error: null, notice: null }),
    TOGGLE_SEAT: (context, { seatNo }) => {
      const chosen = context[step]
      const needed = context.passengers.length
      let seats: string[]
      if (chosen.includes(seatNo)) {
        seats = chosen.filter((seat) => seat !== seatNo)
      } else if (needed === 1) {
        // A solo traveller can move directly to a different seat.
        seats = [seatNo]
      } else if (chosen.length < needed) {
        seats = [...chosen, seatNo]
      } else {
        return to(step, {
          ...context,
          notice: `All ${needed} seats are chosen. Tap a green seat to free it first.`,
        })
      }

      const conflicts = context.conflicts.filter((seat) => seat !== seatNo)
      return to(step, { ...context, [step]: seats, conflicts, notice: null })
    },
    SEATS_TAKEN: (context, { taken }) => {
      const lost = context[step].filter((seat) => taken.includes(seat))
      if (!lost.length) return null
      return to(step, {
        ...context,
        [step]: context[step].filter((seat) => !taken.includes(seat)),
        notice: `Someone just booked ${lost.join(', ')}. Please choose again.`,
      })
    },
    SUBMIT: (context) => {
      const missing = context.passengers.length - context[step].length
      if (missing > 0) {
        return to(step, { ...context, notice: `Choose ${missing} more seat${missing === 1 ? '' : 's'}.` })
      }
      const next = step === 'seats' && context.twoLegs ? 'seats2' : 'holding'
      return to(next, { ...context, error: null, notice: null, conflicts: [] })
    },
    DISMISS: (context) => to(step, { ...context, error: null, notice: null }),
  }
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
      })
    },
  },

  seats: chooseSeats('seats'),
  seats2: chooseSeats('seats2'),

  // No user events here: repeated taps on "Hold seats" do nothing.
  holding: {
    HOLD_OK: (context, event) => to('held', { ...context, booking: event.booking, sentAt: event.sentAt }),
    HOLD_FAILED: (context, event) => {
      const conflicts = event.conflicts ?? []
      const step = event.leg === 2 && context.twoLegs ? 'seats2' : 'seats'
      return to(step, {
        ...context,
        error: event.message,
        conflicts,
        [step]: context[step].filter((seat) => !conflicts.includes(seat)),
        // The refusal completes this attempt. A new selection needs a new key.
        idempotencyKey: newIdempotencyKey(),
      })
    },
  },

  held: {},
})

/** Checkout waits for the server if a payment or cancellation crosses the hold deadline. */
type CheckoutState = 'held' | 'paying' | 'cancelling' | 'paid' | 'cancelled' | 'expired'

interface CheckoutContext {
  ref: string
  error: string | null
  payKey: string
  /** The countdown hit zero while a request was in flight; the server decides. */
  deadlinePassed: boolean
}

type CheckoutEvent =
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
  // Stripe may have completed the payment before the phone returned to the app.
  // Reconcile that return with the server even if the local timer has run out.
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
