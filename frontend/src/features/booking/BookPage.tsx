import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { ApiError, errorMessage, isOfflineError } from '@/lib/api/client'
import { admission } from '@/lib/admission'
import { holdSeats } from '@/lib/booking'
import { useSession } from '@/lib/auth'
import { durationMinutes, formatMoney } from '@/lib/format'
import { useMachine } from '@/lib/fsm'
import { holdDeadline, holdStore, HOLD_MINUTES, type Journey } from '@/lib/holds'
import { useOnline, usePageTitle } from '@/lib/hooks'
import { keys, useAddPassenger, useSavedPassengers, useSchedule, useSeatMap, useTraffic } from '@/lib/queries'
import { stationLabel } from '@/lib/stations'
import { PlusIcon, TrashIcon } from '@/components/icons'
import { Alert, Button, Card, cx, Field, LoadingList, PageHeader, Panel, SectionTitle, Skeleton } from '@/components/ui'
import { JourneySummary, journeyFrom, segmentFare, Steps } from './JourneySummary'
import { initialSelect, MAX_PASSENGERS, passengerProblems, selectMachine } from './machines'
import { SeatLegend, SeatMap } from './SeatMap'
import { WaitingRoom } from './WaitingRoom'
import { SOLD_OUT_SENTENCE, segmentIsSoldOut } from '../../../../shared/src/soldOut.ts'

function conflictSeats(message: string): string[] {
  return [...message.matchAll(/'(\d+[A-Z])'/g)].map((m) => m[1])
}

function seatTakenMessage(error: ApiError): string {
  if (error.code === 'seat_taken' && error.message) return error.message
  return 'That seat was just taken. Please choose another seat.'
}

function contactProblems(email: string, phone: string): { email?: string; phone?: string } {
  const problems: { email?: string; phone?: string } = {}
  const trimmedEmail = email.trim()
  if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    problems.email = 'Enter a valid email, or leave it blank'
  }
  const trimmedPhone = phone.trim()
  if (trimmedPhone) {
    const digits = trimmedPhone.replace(/\D/g, '')
    if (!/^[0-9+().\-\s]+$/.test(trimmedPhone) || digits.length < 6 || trimmedPhone.length > 32) {
      problems.phone = 'Enter a valid phone number, or leave it blank'
    }
  }
  return problems
}

interface BookLeg {
  scheduleId: number
  trainCode: string
  serviceDate: string
  boardStationId: number
  alightStationId: number
  origin: string
  destination: string
  departAt: string | null
  arriveAt: string | null
  fare: number
}

function legFrom(schedule: NonNullable<ReturnType<typeof useSchedule>['data']>, board: number, alight: number): BookLeg | null {
  const journey = journeyFrom(schedule, board, alight)
  if (!journey) return null
  return { ...journey, fare: segmentFare(schedule, board, alight) }
}

function tripFromLegs(legs: BookLeg[]): Journey {
  const last = legs[legs.length - 1]
  const transfer = legs.length > 1
  return {
    scheduleId: legs[0].scheduleId,
    trainCode: legs.map((leg) => leg.trainCode).join(' · '),
    serviceDate: legs[0].serviceDate,
    boardStationId: legs[0].boardStationId,
    alightStationId: last.alightStationId,
    origin: legs[0].origin,
    destination: last.destination,
    departAt: legs[0].departAt,
    arriveAt: last.arriveAt,
    legs: transfer
      ? legs.map((leg) => ({
          scheduleId: leg.scheduleId,
          trainCode: leg.trainCode,
          boardStationId: leg.boardStationId,
          alightStationId: leg.alightStationId,
          origin: leg.origin,
          destination: leg.destination,
          departAt: leg.departAt,
          arriveAt: leg.arriveAt,
        }))
      : undefined,
    interchange: transfer ? legs[0].destination : null,
    waitMinutes: transfer ? durationMinutes(legs[0].arriveAt, legs[1].departAt) : null,
  }
}

function initialPartyCount(raw: string | null): number {
  if (!raw || !raw.trim()) return 1
  const count = Number(raw)
  return Number.isInteger(count) && count >= 1 && count <= MAX_PASSENGERS ? count : 1
}

function emptyPassengers(count: number): string[] {
  return Array.from({ length: count }, () => '')
}

export function BookPage() {
  const { scheduleId } = useParams()
  const [params] = useSearchParams()
  const id = Number(scheduleId)
  const board = Number(params.get('board'))
  const alight = Number(params.get('alight'))
  const initialPassengers = initialPartyCount(params.get('passengers'))
  const schedule = useSchedule(id)
  const traffic = useTraffic()
  const [throughGate, setThroughGate] = useState(() => Boolean(admission.get()))

  usePageTitle('Choose passengers and seats')

  if ((Number.isSafeInteger(id) && id > 0 && schedule.isPending) || traffic.isPending) {
    return (
      <>
        <PageHeader title="Book" back />
        <LoadingList label="Loading train" rows={2} />
      </>
    )
  }
  const leg = schedule.data && legFrom(schedule.data, board, alight)
  if (!schedule.data || !leg) {
    return (
      <>
        <PageHeader title="Book" back />
        <Alert kind="error" title="This journey could not be opened">
          {schedule.error ? errorMessage(schedule.error) : 'The train does not run between those stations.'}
        </Alert>
      </>
    )
  }
  if (traffic.data?.waiting_room && !throughGate) {
    return <WaitingRoom journey={tripFromLegs([leg])} onAdmitted={() => setThroughGate(true)} />
  }
  return (
    <Booking
      key={`${leg.scheduleId}-${leg.boardStationId}-${leg.alightStationId}-${initialPassengers}`}
      legs={[leg]}
      initialPassengers={initialPassengers}
      queueMode={Boolean(traffic.data?.async_booking)}
      onAdmissionLost={() => {
        admission.clear()
        setThroughGate(false)
      }}
    />
  )
}

export function TransferBookPage() {
  const [params] = useSearchParams()
  const firstId = Number(params.get('l1'))
  const secondId = Number(params.get('l2'))
  const initialPassengers = initialPartyCount(params.get('passengers'))
  const first = useSchedule(firstId)
  const second = useSchedule(secondId)
  const traffic = useTraffic()
  const [throughGate, setThroughGate] = useState(() => Boolean(admission.get()))
  usePageTitle('Choose passengers and seats')

  const validIds = [firstId, secondId].every((id) => Number.isSafeInteger(id) && id > 0)
  if ((validIds && (first.isPending || second.isPending)) || traffic.isPending) {
    return (
      <>
        <PageHeader title="Book" back />
        <LoadingList label="Loading trains" rows={2} />
      </>
    )
  }
  const leg1 = first.data && legFrom(first.data, Number(params.get('b1')), Number(params.get('a1')))
  const leg2 = second.data && legFrom(second.data, Number(params.get('b2')), Number(params.get('a2')))
  if (!leg1 || !leg2) {
    return (
      <>
        <PageHeader title="Book" back />
        <Alert kind="error" title="This journey could not be opened">
          {first.error ? errorMessage(first.error) : second.error ? errorMessage(second.error) : 'One of the trains does not run between those stations.'}
        </Alert>
      </>
    )
  }
  if (traffic.data?.waiting_room && !throughGate) {
    return <WaitingRoom journey={tripFromLegs([leg1, leg2])} onAdmitted={() => setThroughGate(true)} />
  }
  return (
    <Booking
      key={`${leg1.scheduleId}-${leg1.boardStationId}-${leg1.alightStationId}-${leg2.scheduleId}-${leg2.boardStationId}-${leg2.alightStationId}-${initialPassengers}`}
      legs={[leg1, leg2]}
      initialPassengers={initialPassengers}
      queueMode={Boolean(traffic.data?.async_booking)}
      onAdmissionLost={() => {
        admission.clear()
        setThroughGate(false)
      }}
    />
  )
}

function Booking({
  legs,
  initialPassengers = 1,
  queueMode,
  onAdmissionLost,
}: {
  legs: BookLeg[]
  initialPassengers?: number
  queueMode: boolean
  onAdmissionLost: () => void
}) {
  const twoLegs = legs.length > 1
  const fare = legs.reduce((sum, leg) => sum + leg.fare, 0)
  const journey = tripFromLegs(legs)
  const session = useSession()!
  const navigate = useNavigate()
  const qc = useQueryClient()
  const online = useOnline()
  const saved = useSavedPassengers()
  const addSaved = useAddPassenger()
  const [rememberNames, setRememberNames] = useState(true)
  const [contactEmail, setContactEmail] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const nameRefs = useRef<(HTMLInputElement | null)[]>([])
  const [showErrors, setShowErrors] = useState(false)
  const [inspected, setInspected] = useState<string | null>(null)

  const [state, send] = useMachine(selectMachine, () => initialSelect(emptyPassengers(initialPassengers), twoLegs), {
    holding: (ctx, send) => {
      const nextTrain = legs[1]
      const failedLeg = (message: string): 1 | 2 => (nextTrain && message.includes(nextTrain.trainCode) ? 2 : 1)
      const body = nextTrain
        ? {
            passenger_names: ctx.passengers,
            contact_email: contactEmail.trim() || null,
            contact_phone: contactPhone.trim() || null,
            legs: [
              {
                schedule_id: legs[0].scheduleId,
                board_station_id: legs[0].boardStationId,
                alight_station_id: legs[0].alightStationId,
                seat_nos: ctx.seats,
              },
              {
                schedule_id: nextTrain.scheduleId,
                board_station_id: nextTrain.boardStationId,
                alight_station_id: nextTrain.alightStationId,
                seat_nos: ctx.seats2,
              },
            ],
          }
        : {
            schedule_id: legs[0].scheduleId,
            board_station_id: legs[0].boardStationId,
            alight_station_id: legs[0].alightStationId,
            seat_nos: ctx.seats,
            passenger_names: ctx.passengers,
            contact_email: contactEmail.trim() || null,
            contact_phone: contactPhone.trim() || null,
          }
      holdSeats(body, ctx.idempotencyKey, queueMode)
        .then(({ data, sentAt }) => send({ type: 'HOLD_OK', booking: data, sentAt }))
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 403 && /waiting room/i.test(error.message)) {
            onAdmissionLost()
            void qc.invalidateQueries({ queryKey: ['traffic'] })
            send({ type: 'HOLD_FAILED', leg: twoLegs ? 2 : 1, message: errorMessage(error) })
            return
          }
          const leg = error instanceof ApiError && error.status === 409 ? failedLeg(error.message) : twoLegs ? 2 : 1
          if (error instanceof ApiError && (error.code === 'seat_taken' || error.status === 409)) {
            send({
              type: 'HOLD_FAILED',
              leg,
              message: error.code === 'seat_taken' ? seatTakenMessage(error) : 'Some seats were taken by someone else a moment ago. Please choose again.',
              conflicts: error.seats.length > 0 ? error.seats : conflictSeats(error.message),
            })
          } else {
            send({
              type: 'HOLD_FAILED',
              leg,
              message: isOfflineError(error)
                ? 'You are offline, so the seats could not be held. Nothing was booked.'
                : errorMessage(error),
            })
          }
          for (const held of legs) {
            void qc.invalidateQueries({ queryKey: keys.seats(held.scheduleId, held.boardStationId, held.alightStationId) })
          }
        })
    },
    held: (ctx) => {
      const booking = ctx.booking!
      holdStore.add({
        ref: booking.booking_ref,
        userId: session.userId,
        expiresAt: holdDeadline(booking, ctx.sentAt),
        journey,
        state: 'active',
      })
      if (rememberNames) {
        const known = new Set((saved.data ?? []).map((p) => p.name.toLowerCase()))
        for (const name of ctx.passengers) {
          if (!known.has(name.toLowerCase())) addSaved.mutate({ name })
        }
      }
      qc.setQueryData(keys.bookings(session.userId), (list: unknown) =>
        Array.isArray(list) ? [booking, ...list] : list,
      )
      void qc.invalidateQueries({ queryKey: ['journeys'] })
      void qc.invalidateQueries({ queryKey: ['search'] })
      navigate(`/checkout/${booking.booking_ref}`, { replace: true })
    },
  })

  const { value, context } = state
  const onSecond = value === 'seats2' || (value === 'holding' && twoLegs)
  const choosingSeats = value === 'seats' || value === 'seats2' || value === 'holding'
  const active = onSecond && legs[1] ? legs[1] : legs[0]
  const chosenSeats = onSecond ? context.seats2 : context.seats
  const map1 = useSeatMap(
    legs[0].scheduleId,
    legs[0].boardStationId,
    legs[0].alightStationId,
    value === 'seats' || (value === 'holding' && !twoLegs),
  )
  const map2 = useSeatMap(
    onSecond && legs[1] ? legs[1].scheduleId : 0,
    onSecond && legs[1] ? legs[1].boardStationId : 0,
    onSecond && legs[1] ? legs[1].alightStationId : 0,
    onSecond,
  )
  const seatMap = onSecond ? map2 : map1
  const soldOut = segmentIsSoldOut(seatMap.data?.seats)

  // A background refresh found seats someone else just bought.
  useEffect(() => {
    if (!seatMap.data) return
    send({ type: 'SEATS_TAKEN', taken: seatMap.data.seats.filter((s) => s.taken).map((s) => s.seat_no) })
  }, [seatMap.data, send])

  const focusNewRow = useRef(false)
  useEffect(() => {
    if (!focusNewRow.current) return
    focusNewRow.current = false
    nameRefs.current[context.passengers.length - 1]?.focus()
  }, [context.passengers.length])

  const problems = passengerProblems(context.passengers)
  const contact = contactProblems(contactEmail, contactPhone)
  const step = value === 'passengers' ? 1 : 2
  const seatTitle =
    value === 'seats2'
      ? `Seats on ${legs[1]?.trainCode ?? 'the next train'}`
      : twoLegs
        ? `Seats on ${legs[0].trainCode}`
        : 'Choose seats'
  const holdingNow = value === 'holding'

  const next = () => {
    setShowErrors(true)
    if (contact.email || contact.phone) return
    if (!send({ type: 'NEXT' }) || problems.some(Boolean)) {
      nameRefs.current[problems.findIndex(Boolean)]?.focus()
    }
  }

  const editingPassengers = value === 'passengers'
  const party = context.passengers.length
  const contactLine = [contactEmail.trim(), contactPhone.trim()].filter(Boolean).join(' · ')

  return (
    <>
      <PageHeader
        title={step === 1 ? 'Who is travelling?' : seatTitle}
        back={step === 1 ? true : undefined}
      />
      <Steps current={step} />
      <div className="mb-4">
        <JourneySummary journey={journey} />
      </div>

      {/* One workspace. A wide screen shows the steps side by side; a narrow screen shows the active step. */}
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[22rem_minmax(0,1fr)_20rem]">
        {editingPassengers ? (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault()
              next()
            }}
            className="space-y-4"
          >
            {context.error && showErrors && <Alert kind="error">{context.error}</Alert>}

            {saved.data && saved.data.length > 0 && (
              <section aria-labelledby="saved-title">
                <SectionTitle id="saved-title">Saved passengers</SectionTitle>
                <ul className="flex flex-wrap gap-2">
                  {saved.data.map((p) => {
                    const added = context.passengers.some((n) => n.trim().toLowerCase() === p.name.toLowerCase())
                    return (
                      <li key={p.id}>
                        <button
                          type="button"
                          aria-pressed={added}
                          disabled={!added && context.passengers.filter((n) => n.trim()).length >= MAX_PASSENGERS}
                          onClick={() => {
                            if (added) {
                              const index = context.passengers.findIndex((n) => n.trim().toLowerCase() === p.name.toLowerCase())
                              if (context.passengers.length > 1) send({ type: 'REMOVE_PASSENGER', index })
                              else send({ type: 'SET_NAME', index, name: '' })
                            } else {
                              send({ type: 'ADD_PASSENGER', name: p.name })
                            }
                          }}
                          className={
                            added
                              ? 'tap rounded-full bg-brand-700 px-4 font-medium text-white'
                              : 'tap rounded-full bg-white px-4 font-medium text-slate-800 ring-1 ring-slate-400 disabled:text-slate-400'
                          }
                        >
                          <span aria-hidden="true">{added ? '✓ ' : '+ '}</span>
                          {p.name}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )}

            <Card>
              <ul className="space-y-4">
                {context.passengers.map((name, index) => (
                  <li key={index} className="flex items-end gap-2">
                    <Field
                      ref={(el) => {
                        nameRefs.current[index] = el
                      }}
                      className="flex-1"
                      label={`Passenger ${index + 1} full name`}
                      autoComplete={index === 0 ? 'name' : 'off'}
                      value={name}
                      maxLength={128}
                      onChange={(e) => send({ type: 'SET_NAME', index, name: e.target.value })}
                      error={showErrors ? problems[index] || undefined : undefined}
                    />
                    {context.passengers.length > 1 && (
                      <button
                        type="button"
                        onClick={() => send({ type: 'REMOVE_PASSENGER', index })}
                        className="tap mb-0.5 inline-flex items-center justify-center rounded-lg text-red-700 hover:bg-red-50"
                      >
                        <TrashIcon />
                        <span className="sr-only">Remove passenger {index + 1}</span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                <Button
                  variant="secondary"
                  disabled={context.passengers.length >= MAX_PASSENGERS}
                  onClick={() => {
                    setShowErrors(false)
                    focusNewRow.current = true
                    send({ type: 'ADD_PASSENGER' })
                  }}
                >
                  <PlusIcon className="size-5" />
                  Add passenger
                </Button>
                <span className="text-sm text-slate-600">Up to {MAX_PASSENGERS} per booking</span>
              </div>
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <Field
                  label="Contact email"
                  type="email"
                  autoComplete="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  error={showErrors ? contact.email : undefined}
                />
                <Field
                  label="Contact phone"
                  type="tel"
                  autoComplete="tel"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  error={showErrors ? contact.phone : undefined}
                />
              </div>
              <label className="mt-4 flex min-h-11 items-center gap-3 text-slate-800">
                <input
                  type="checkbox"
                  checked={rememberNames}
                  onChange={(e) => setRememberNames(e.target.checked)}
                  className="size-5 accent-brand-700"
                />
                Save these passengers for next time
              </label>
            </Card>

            <div className="sticky bottom-20 z-10 md:bottom-4 lg:static">
              <Button type="submit" block>
                Continue to seats
              </Button>
            </div>
          </form>
        ) : (
          <Panel
            title="Passengers"
            className="hidden xl:block"
            action={
              value === 'seats' && (
                <Button variant="ghost" size="sm" onClick={() => send({ type: 'BACK' })}>
                  Edit<span className="sr-only"> passengers</span>
                </Button>
              )
            }
          >
            <ol className="space-y-1">
              {context.passengers.map((name, i) => (
                <li key={i} className="flex gap-2">
                  <span className="w-5 shrink-0 text-slate-500 tabular-nums">{i + 1}.</span>
                  <span className="min-w-0 break-words font-medium">{name}</span>
                </li>
              ))}
            </ol>
            {contactLine && <p className="mt-3 break-words text-sm text-slate-600">{contactLine}</p>}
          </Panel>
        )}

        <div className={cx('min-w-0 space-y-4', editingPassengers && 'hidden xl:block')}>
          {choosingSeats && context.error && <Alert kind="error">{context.error}</Alert>}
          {choosingSeats && !online && (
            <Alert kind="warning" title="You are offline">
              Seats cannot be held without a connection. The map may be out of date.
            </Alert>
          )}

          <Card>
            {twoLegs && (
              <ol aria-label="Trains on this journey" className="mb-4 grid grid-cols-2 gap-2 text-sm">
                {legs.map((leg, i) => {
                  const current = (i === 1) === onSecond
                  return (
                    <li
                      key={leg.scheduleId}
                      aria-current={current ? 'step' : undefined}
                      className={cx(
                        'rounded-lg px-3 py-2 ring-1 ring-inset',
                        current ? 'bg-brand-50 text-brand-900 ring-brand-700' : 'text-slate-600 ring-slate-300',
                      )}
                    >
                      <span className="block text-xs">Train {i + 1}</span>
                      <span className="font-semibold">{leg.trainCode}</span> {stationLabel(leg.origin)} → {stationLabel(leg.destination)}
                    </li>
                  )
                })}
              </ol>
            )}
            {soldOut && (
              <p
                role="status"
                className="mb-3 rounded-lg bg-red-50 px-4 py-3 text-sm font-semibold text-red-800 ring-1 ring-inset ring-red-300"
              >
                {SOLD_OUT_SENTENCE}
              </p>
            )}
            <SeatLegend />
            <div className="mt-4">
              {seatMap.isPending ? (
                <div role="status">
                  <span className="sr-only">Loading seat map</span>
                  <Skeleton className="mx-auto h-96 max-w-sm" />
                </div>
              ) : seatMap.isError && !seatMap.data ? (
                <Alert kind="error" action={<Button variant="secondary" onClick={() => seatMap.refetch()}>Try again</Button>}>
                  {errorMessage(seatMap.error)}
                </Alert>
              ) : (
                <SeatMap
                  seats={seatMap.data?.seats ?? []}
                  selected={chosenSeats}
                  conflicts={context.conflicts}
                  disabled={holdingNow || soldOut || editingPassengers}
                  label={
                    soldOut
                      ? `Seat map for ${active.trainCode}. ${SOLD_OUT_SENTENCE}`
                      : editingPassengers
                        ? `Seat map for ${active.trainCode}. Seats can be chosen after the passengers are entered.`
                        : `Seat map for ${active.trainCode}. Choose ${party} seat${party > 1 ? 's' : ''}.`
                  }
                  onToggle={(seatNo) => send({ type: 'TOGGLE_SEAT', seatNo })}
                  onInspect={setInspected}
                />
              )}
            </div>
            {/* Sighted pointer users only: the same words are each seat's accessible name. */}
            <p aria-hidden="true" className="mt-3 hidden min-h-5 text-center text-sm text-slate-600 lg:block">
              {inspected ??
                (editingPassengers
                  ? 'Seats can be chosen after the passengers are entered.'
                  : 'Point at a seat to see where it is.')}
            </p>
          </Card>
        </div>

        {/* Below the desktop width its two boxes join the page flow, so the action bar can stay in view over the map. */}
        <aside className={cx('lg:sticky lg:top-24 lg:block lg:space-y-4', editingPassengers ? 'hidden' : 'contents')}>
          <Card>
            <SectionTitle>Seat for each passenger</SectionTitle>
            <ol className="space-y-1">
              {context.passengers.map((name, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <span className="min-w-0 break-words">{name.trim() || `Passenger ${i + 1}`}</span>
                  {twoLegs ? (
                    <span className="shrink-0 text-right text-sm">
                      {[context.seats[i], context.seats2[i]].map((seat, leg) => (
                        <span key={leg} className={cx('block', seat ? 'font-semibold' : 'text-slate-600')}>
                          {legs[leg].trainCode} · {seat ? `Seat ${seat}` : 'Not chosen'}
                        </span>
                      ))}
                    </span>
                  ) : (
                    <span className={cx('shrink-0', chosenSeats[i] ? 'font-semibold' : 'text-slate-600')}>
                      {chosenSeats[i] ? `Seat ${chosenSeats[i]}` : 'Not chosen'}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </Card>

          <div className="sticky bottom-20 z-10 rounded-lg bg-white p-3 shadow-lg ring-1 ring-slate-200 md:bottom-4 lg:static lg:p-4 lg:shadow-none">
            {choosingSeats && (
              <p role="status" className="mb-2 text-sm font-medium text-amber-900 empty:hidden">
                {context.notice}
              </p>
            )}
            <div className="mb-2 flex items-baseline justify-between">
              <span className="text-sm text-slate-700">
                {party} × {formatMoney(fare)}
                {twoLegs ? ' for both trains' : ''}
              </span>
              <span className="text-xl font-bold tabular-nums">{formatMoney(fare * party)}</span>
            </div>
            {choosingSeats ? (
              <div className="flex gap-2">
                <Button variant="secondary" disabled={holdingNow} onClick={() => send({ type: 'BACK' })}>
                  Back
                </Button>
                <Button
                  className="flex-1"
                  busy={holdingNow}
                  disabled={!online || soldOut}
                  onClick={() => send({ type: 'SUBMIT' })}
                >
                  {holdingNow
                    ? queueMode
                      ? 'Queuing your booking…'
                      : 'Holding seats…'
                    : twoLegs && value === 'seats'
                      ? 'Continue to the next train'
                      : `Hold ${party > 1 ? `${party} seats` : 'seat'} for ${HOLD_MINUTES} min`}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-slate-600">Nothing is held until you choose seats and press hold.</p>
            )}
          </div>
        </aside>
      </div>
    </>
  )
}
