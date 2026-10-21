import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'
import { ApiError, errorMessage, isOfflineError } from '@/lib/api/client'
import { admission } from '@/lib/admission'
import { holdSeats } from '@/lib/booking'
import { useSession } from '@/lib/auth'
import { formatMoney } from '@/lib/format'
import { useMachine } from '@/lib/fsm'
import { holdDeadline, holdStore, HOLD_MINUTES } from '@/lib/holds'
import { useOnline, usePageTitle } from '@/lib/hooks'
import { keys, useAddPassenger, useSavedPassengers, useSchedule, useSeatMap, useTraffic } from '@/lib/queries'
import { PlusIcon, TrashIcon } from '@/components/icons'
import { Alert, Button, Card, Field, LoadingList, PageHeader, SectionTitle, Skeleton } from '@/components/ui'
import { JourneySummary, journeyFrom, segmentFare, Steps } from './JourneySummary'
import { conflictSeats, initialSelect, MAX_PASSENGERS, passengerProblems, selectMachine } from './machines'
import { SeatLegend, SeatMap } from './SeatMap'
import { WaitingRoom } from './WaitingRoom'

function conflictSeats(message: string): string[] {
  return [...message.matchAll(/'(\d+[A-Z])'/g)].map((m) => m[1])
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
export function BookPage() {
  const { scheduleId } = useParams()
  const [params] = useSearchParams()
  const id = Number(scheduleId)
  const board = Number(params.get('board'))
  const alight = Number(params.get('alight'))
  const schedule = useSchedule(id)
  const traffic = useTraffic()
  const [throughGate, setThroughGate] = useState(() => Boolean(admission.get()))

  usePageTitle('Choose passengers and seats')

  if (schedule.isPending || traffic.isPending) {
    return (
      <>
        <PageHeader title="Book" back />
        <LoadingList label="Loading train" rows={2} />
      </>
    )
  }
  const journey = schedule.data && journeyFrom(schedule.data, board, alight)
  if (!schedule.data || !journey) {
    return (
      <>
        <PageHeader title="Book" back />
        <Alert kind="error" title="This journey could not be opened">
          {schedule.error ? errorMessage(schedule.error) : 'The train does not run between those stations.'}
        </Alert>
      </>
    )
  }
  const fare = segmentFare(schedule.data, board, alight)
  if (traffic.data?.waiting_room && !throughGate) {
    return <WaitingRoom journey={journey} onAdmitted={() => setThroughGate(true)} />
  }
  return (
    <Booking
      journey={journey}
      fare={fare}
      queueMode={Boolean(traffic.data?.async_booking)}
      onAdmissionLost={() => {
        admission.clear()
        setThroughGate(false)
      }}
    />
  )
}

function Booking({
  journey,
  fare,
  queueMode,
  onAdmissionLost,
}: {
  journey: NonNullable<ReturnType<typeof journeyFrom>>
  fare: number
  queueMode: boolean
  onAdmissionLost: () => void
}) {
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

  const [state, send] = useMachine(selectMachine, () => initialSelect(), {
    holding: (ctx, send) => {
      holdSeats(
        {
          schedule_id: journey.scheduleId,
          board_station_id: journey.boardStationId,
          alight_station_id: journey.alightStationId,
          seat_nos: ctx.seats,
          passenger_names: ctx.passengers,
          contact_email: contactEmail.trim() || null,
          contact_phone: contactPhone.trim() || null,
        },
        ctx.idempotencyKey,
        queueMode,
      )
        .then(({ data, sentAt }) => send({ type: 'HOLD_OK', booking: data, sentAt }))
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 403 && /waiting room/i.test(error.message)) {
            onAdmissionLost()
            return
          }
          if (error instanceof ApiError && error.status === 409) {
            send({
              type: 'HOLD_FAILED',
              message: 'Some seats were taken by someone else a moment ago. Please choose again.',
              conflicts: conflictSeats(error.message),
            })
          } else {
            send({
              type: 'HOLD_FAILED',
              message: isOfflineError(error)
                ? 'You are offline, so the seats could not be held. Nothing was booked.'
                : errorMessage(error),
            })
          }
          void qc.invalidateQueries({ queryKey: keys.seats(journey.scheduleId, journey.boardStationId, journey.alightStationId) })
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
      void qc.invalidateQueries({ queryKey: ['search'] })
      navigate(`/checkout/${booking.booking_ref}`, { replace: true })
    },
  })

  const { value, context } = state
  const onSeats = value === 'seats' || value === 'holding'
  const seatMap = useSeatMap(journey.scheduleId, journey.boardStationId, journey.alightStationId, onSeats)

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

  const next = () => {
    setShowErrors(true)
    if (contact.email || contact.phone) return
    if (!send({ type: 'NEXT' }) || problems.some(Boolean)) {
      nameRefs.current[problems.findIndex(Boolean)]?.focus()
    }
  }

  return (
    <>
      <PageHeader
        title={step === 1 ? 'Who is travelling?' : 'Choose seats'}
        back={step === 1 ? true : undefined}
      />
      <Steps current={step} />
      <div className="mb-4">
        <JourneySummary journey={journey} />
      </div>

      {value === 'passengers' && (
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
                      className="tap mb-0.5 inline-flex items-center justify-center rounded-xl text-red-700 hover:bg-red-50"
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

          <Card>
            <SectionTitle>Contact details</SectionTitle>
            <p className="mb-3 text-sm text-slate-600">
              Optional. The confirmation email goes to this address. Leave it blank and we use your account email.
            </p>
            <div className="space-y-3">
              <Field
                label="Contact email"
                type="email"
                autoComplete="email"
                inputMode="email"
                value={contactEmail}
                maxLength={255}
                onChange={(event) => setContactEmail(event.target.value)}
                error={showErrors ? contact.email : undefined}
              />
              <Field
                label="Contact phone"
                type="tel"
                autoComplete="tel"
                inputMode="tel"
                value={contactPhone}
                maxLength={32}
                onChange={(event) => setContactPhone(event.target.value)}
                error={showErrors ? contact.phone : undefined}
              />
            </div>
          </Card>

          <div className="sticky bottom-20 z-10 md:bottom-4">
            <Button type="submit" block>
              Continue to seats
            </Button>
          </div>
        </form>
      )}

      {onSeats && (
        <div className="space-y-4">
          {context.error && <Alert kind="error">{context.error}</Alert>}
          {!online && (
            <Alert kind="warning" title="You are offline">
              Seats cannot be held without a connection. The map may be out of date.
            </Alert>
          )}

          <Card>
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
                  seats={seatMap.data.seats}
                  selected={context.seats}
                  conflicts={context.conflicts}
                  disabled={value === 'holding'}
                  label={`Seat map for ${journey.trainCode}. Choose ${context.passengers.length} seat${context.passengers.length > 1 ? 's' : ''}.`}
                  onToggle={(seatNo) => send({ type: 'TOGGLE_SEAT', seatNo })}
                />
              )}
            </div>
          </Card>

          <Card>
            <SectionTitle>Seat for each passenger</SectionTitle>
            <ol className="space-y-1">
              {context.passengers.map((name, i) => (
                <li key={i} className="flex justify-between gap-2">
                  <span>{name}</span>
                  <span className={context.seats[i] ? 'font-semibold' : 'text-slate-600'}>
                    {context.seats[i] ? `Seat ${context.seats[i]}` : 'Not chosen'}
                  </span>
                </li>
              ))}
            </ol>
          </Card>

          <div className="sticky bottom-20 z-10 rounded-2xl bg-white p-3 shadow-lg ring-1 ring-slate-200 md:bottom-4">
            <p role="status" className="mb-2 text-sm font-medium text-amber-900 empty:hidden">
              {context.notice}
            </p>
            <div className="mb-2 flex items-baseline justify-between">
              <span className="text-sm text-slate-700">
                {context.passengers.length} × {formatMoney(fare)}
              </span>
              <span className="text-xl font-bold">{formatMoney(fare * context.passengers.length)}</span>
            </div>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={value === 'holding'} onClick={() => send({ type: 'BACK' })}>
                Back
              </Button>
              <Button
                className="flex-1"
                busy={value === 'holding'}
                disabled={!online}
                onClick={() => send({ type: 'SUBMIT' })}
              >
                {value === 'holding'
                  ? queueMode
                    ? 'Queuing your booking…'
                    : 'Holding seats…'
                  : `Hold ${context.passengers.length > 1 ? `${context.passengers.length} seats` : 'seat'} for ${HOLD_MINUTES} min`}
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
