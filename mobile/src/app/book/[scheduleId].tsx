import { useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Redirect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router'
import { SeatMap } from '@/components/SeatMap'
import { WaitingRoom } from '@/components/WaitingRoom'
import { Alert, Button, Card, Field, Loading } from '@/components/ui'
import { admission, useAdmissionReady } from '@/lib/admission'
import { ApiError, api, errorMessage } from '@/lib/api'
import { contactProblems } from '@/lib/contact'
import { bookHref, bookingRequest, waitMinutes } from '@/lib/journeys'
import { useSession } from '@/lib/auth'
import { useMachine } from '@/lib/fsm'
import { holdDeadline, holdStore, HOLD_MINUTES } from '@/lib/holds'
import { useOnline } from '@/lib/online'
import { num, one } from '@/lib/params'
import { partySize } from '@/lib/party'
import { useSavedPassengers, useSchedule, useSeatMap, useTraffic } from '@/lib/queries'
import { queryClient, keys } from '@/lib/queryClient'
import {
  formatMoney,
  holdFailure,
  initialSelect,
  journeyFrom,
  MAX_PASSENGERS,
  passengerProblems,
  savedPassengerAction,
  segmentFare,
  segmentIsSoldOut,
  selectMachine,
  SOLD_OUT_SENTENCE,
} from '@/lib/rail'
import { stationLabel } from '@/lib/stations'
import { colors } from '@/lib/theme'

export default function BookScreen() {
  const ready = useAdmissionReady()
  return ready ? <BookWithAdmission /> : <Loading label="Loading train" />
}

function BookWithAdmission() {
  const params = useLocalSearchParams<{
    scheduleId?: string
    board?: string
    alight?: string
    schedule2?: string
    board2?: string
    alight2?: string
    passengers?: string
  }>()
  const id = num(params.scheduleId)
  const board = num(params.board)
  const alight = num(params.alight)
  const secondId = num(params.schedule2)
  const secondBoard = num(params.board2)
  const secondAlight = num(params.alight2)
  const initialPassengers = partySize(one(params.passengers)) ?? 1
  const session = useSession()
  const schedule = useSchedule(id)
  const secondSchedule = useSchedule(secondId)
  const traffic = useTraffic()
  const [throughGate, setThroughGate] = useState(() => Boolean(admission.get()))
  const legs = [{ schedule_id: id, board_station_id: board, alight_station_id: alight }]
  const transfer = params.schedule2 != null || params.board2 != null || params.alight2 != null
  if (transfer) {
    legs.push({ schedule_id: secondId, board_station_id: secondBoard, alight_station_id: secondAlight })
  }
  const next = bookHref({ legs }, initialPassengers)

  if (!session) return <Redirect href={`/login?next=${encodeURIComponent(next)}`} />

  const validIds = legs.every((leg) =>
    Object.values(leg).every((value) => Number.isInteger(value) && value > 0),
  )
  const waiting =
    validIds && (schedule.isPending || (secondId > 0 && secondSchedule.isPending) || traffic.isPending)
  if (waiting) return <Loading label="Loading train" />
  const journey = schedule.data && journeyFrom(schedule.data, board, alight)
  const second = secondId > 0 && secondSchedule.data
    ? journeyFrom(secondSchedule.data, secondBoard, secondAlight)
    : null
  if (!validIds || !schedule.data || !journey || (secondId > 0 && !second)) {
    const scheduleError = schedule.error ?? secondSchedule.error
    return (
      <View style={styles.page}>
        <Alert title="This journey could not be opened">
          {scheduleError ? errorMessage(scheduleError) : 'The train does not run between those stations.'}
        </Alert>
      </View>
    )
  }
  const summary = second
    ? `${journey.trainCode} · ${second.trainCode} · change at ${stationLabel(journey.destination)}`
    : `${journey.trainCode} · ${stationLabel(journey.origin)} to ${stationLabel(journey.destination)}`
  if (traffic.data?.waiting_room && !throughGate) {
    return <WaitingRoom summary={summary} onAdmitted={() => setThroughGate(true)} />
  }
  return (
    <Booking
      key={`${session.userId}:${next}`}
      journey={journey}
      fare={segmentFare(schedule.data, board, alight)}
      next={
        second && secondSchedule.data
          ? { journey: second, fare: segmentFare(secondSchedule.data, secondBoard, secondAlight) }
          : undefined
      }
      initialPassengers={initialPassengers}
      userId={session.userId}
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
  next,
  initialPassengers = 1,
  userId,
  queueMode,
  onAdmissionLost,
}: {
  journey: NonNullable<ReturnType<typeof journeyFrom>>
  fare: number
  next?: { journey: NonNullable<ReturnType<typeof journeyFrom>>; fare: number }
  initialPassengers?: number
  userId: number
  queueMode: boolean
  onAdmissionLost: () => void
}) {
  const router = useRouter()
  const navigation = useNavigation()
  const online = useOnline()
  const saved = useSavedPassengers()
  const [showErrors, setShowErrors] = useState(false)
  const [rememberNames, setRememberNames] = useState(true)
  const [contactEmail, setContactEmail] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const initial = () =>
    initialSelect(
      Array.from({ length: initialPassengers }, () => ''),
      Boolean(next),
    )
  const [state, send] = useMachine(selectMachine, initial, {
    holding: (ctx, send) => {
      const legs = [{ ...journey, seats: ctx.seats }]
      if (next) legs.push({ ...next.journey, seats: ctx.seats2 })
      const body = bookingRequest(ctx.passengers, legs, { email: contactEmail, phone: contactPhone })
      api
        .createBooking(body, ctx.idempotencyKey, queueMode)
        .then(({ data, sentAt }) => send({ type: 'HOLD_OK', booking: data, sentAt }))
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 403 && /waiting room/i.test(error.message)) {
            onAdmissionLost()
            return
          }
          send(holdFailure(error, next?.journey.trainCode))

          for (const leg of legs) {
            void queryClient.invalidateQueries({
              queryKey: keys.seats(leg.scheduleId, leg.boardStationId, leg.alightStationId),
            })
          }
        })
    },
    held: (ctx) => {
      const booking = ctx.booking!
      holdStore.add({
        ref: booking.booking_ref,
        userId,
        expiresAt: holdDeadline(booking, ctx.sentAt),
        journey: next
          ? {
              ...journey,
              trainCode: `${journey.trainCode} · ${next.journey.trainCode}`,
              destination: next.journey.destination,
              arriveAt: next.journey.arriveAt,
            }
          : journey,
        state: 'active',
      })
      queryClient.setQueryData(keys.bookings(userId), (list: unknown) =>
        Array.isArray(list) ? [booking, ...list] : [booking],
      )
      if (rememberNames) {
        const known = new Set((saved.data ?? []).map((passenger) => passenger.name.toLowerCase()))
        for (const name of ctx.passengers) {
          if (!known.has(name.toLowerCase())) void api.addPassenger(name).catch(() => undefined)
        }
        void queryClient.invalidateQueries({ queryKey: keys.passengers(userId) })
      }
      void queryClient.invalidateQueries({ queryKey: keys.searchRoot })
      router.replace(`/checkout/${booking.booking_ref}`)
    },
  })

  const { value, context } = state
  const onSeats = value === 'seats' || value === 'seats2' || value === 'holding'
  const showingSecond = value === 'seats2' || (value === 'holding' && context.twoLegs)
  const firstMap = useSeatMap(
    journey.scheduleId,
    journey.boardStationId,
    journey.alightStationId,
    onSeats && !showingSecond,
  )
  const secondMap = useSeatMap(
    next?.journey.scheduleId ?? 0,
    next?.journey.boardStationId ?? 0,
    next?.journey.alightStationId ?? 0,
    onSeats && showingSecond,
  )
  const seatMap = showingSecond ? secondMap : firstMap
  const chosen = showingSecond ? context.seats2 : context.seats
  const soldOut = segmentIsSoldOut(seatMap.data?.seats)
  useEffect(() => {
    if (!seatMap.data || (value !== 'seats' && value !== 'seats2')) return
    send({
      type: 'SEATS_TAKEN',
      taken: seatMap.data.seats.filter((seat) => seat.taken).map((seat) => seat.seat_no),
    })
  }, [seatMap.data, value, send])

  useEffect(() => {
    navigation.setOptions({
      title: value === 'passengers' ? 'Passengers' : showingSecond ? 'Next train' : 'Choose seats',
    })
  }, [navigation, value, showingSecond])

  const problems = passengerProblems(context.passengers)
  const contact = contactProblems(contactEmail, contactPhone)
  const total = (fare + (next?.fare ?? 0)) * context.passengers.length
  const wait = next ? waitMinutes(journey.arriveAt, next.journey.departAt) : null

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Text style={styles.journey}>
        {next
          ? `${journey.trainCode} · ${next.journey.trainCode} · change at ${stationLabel(journey.destination)}${wait != null ? ` · wait ${wait} min` : ''}`
          : `${journey.trainCode} · ${stationLabel(journey.origin)} to ${stationLabel(journey.destination)}`}
      </Text>
      {next ? (
        <Text style={styles.hint}>
          {journey.trainCode}: {stationLabel(journey.origin)} to {stationLabel(journey.destination)}. Then{' '}
          {next.journey.trainCode}: {stationLabel(next.journey.origin)} to{' '}
          {stationLabel(next.journey.destination)}. Both trains are one booking.
        </Text>
      ) : null}
      {!online && (
        <Alert tone="warning" title="You are offline">
          Seats cannot be held without a connection.
        </Alert>
      )}

      {value === 'passengers' && (
        <View style={styles.gap}>
          {context.error && showErrors ? <Alert>{context.error}</Alert> : null}
          {saved.data && saved.data.length > 0 ? (
            <View style={styles.chips}>
              <Text style={styles.hint}>Saved passengers</Text>
              {saved.data.map((passenger) => {
                const { added, disabled, event } = savedPassengerAction(context.passengers, passenger.name)
                return (
                  <Pressable
                    key={passenger.id}
                    accessibilityRole="button"
                    accessibilityState={{ selected: added, disabled }}
                    disabled={disabled}
                    onPress={() => send(event)}
                    style={[styles.chip, added && styles.chipOn]}
                  >
                    <Text style={[styles.chipText, added && styles.chipTextOn]}>
                      {added ? '✓ ' : '+ '}
                      {passenger.name}
                    </Text>
                  </Pressable>
                )
              })}
            </View>
          ) : null}
          {context.passengers.map((name, index) => (
            <View key={index} style={styles.nameRow}>
              <View style={{ flex: 1 }}>
                <Field
                  label={`Passenger ${index + 1} full name`}
                  value={name}
                  onChangeText={(text) => send({ type: 'SET_NAME', index, name: text })}
                  error={showErrors ? problems[index] || undefined : undefined}
                />
              </View>
              {context.passengers.length > 1 && (
                <Button
                  label="Remove"
                  tone="danger"
                  onPress={() => send({ type: 'REMOVE_PASSENGER', index })}
                />
              )}
            </View>
          ))}
          <Button
            label="Add passenger"
            tone="secondary"
            disabled={context.passengers.length >= MAX_PASSENGERS}
            onPress={() => {
              setShowErrors(false)
              send({ type: 'ADD_PASSENGER' })
            }}
          />
          <Text style={styles.hint}>Up to {MAX_PASSENGERS} passengers.</Text>
          <Field
            label="Contact email"
            value={contactEmail}
            onChangeText={setContactEmail}
            keyboard="email-address"
            autoComplete="email"
            error={showErrors ? contact.email : undefined}
          />
          <Field
            label="Contact phone"
            value={contactPhone}
            onChangeText={setContactPhone}
            keyboard="phone-pad"
            autoComplete="tel"
            error={showErrors ? contact.phone : undefined}
          />
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: rememberNames }}
            onPress={() => setRememberNames((value) => !value)}
            style={styles.check}
          >
            <View style={[styles.box, rememberNames && styles.boxOn]}>
              {rememberNames ? <Text style={styles.tick}>✓</Text> : null}
            </View>
            <Text style={styles.checkLabel}>Save these passengers for next time</Text>
          </Pressable>
          <Button
            label="Continue to seats"
            onPress={() => {
              setShowErrors(true)
              if (contact.email || contact.phone) return
              send({ type: 'NEXT' })
            }}
          />
        </View>
      )}

      {onSeats && (
        <View style={styles.gap}>
          {context.error ? <Alert>{context.error}</Alert> : null}
          <Text style={styles.hint}>
            Business class is the front rows. Standard class is behind them. A grey seat with a cross is
            already sold on this part of the journey.
          </Text>
          {soldOut ? (
            <Text accessibilityLiveRegion="polite" style={styles.soldOut}>
              {SOLD_OUT_SENTENCE}
            </Text>
          ) : null}
          <Card>
            {seatMap.isPending ? (
              <Loading label="Loading seat map" />
            ) : seatMap.isError || !seatMap.data ? (
              <Alert>
                {seatMap.error ? errorMessage(seatMap.error) : 'The seat map could not be loaded.'}
              </Alert>
            ) : (
              <SeatMap
                seats={seatMap.data.seats}
                selected={chosen}
                conflicts={context.conflicts}
                disabled={value === 'holding' || soldOut}
                label={`Seat map for ${(showingSecond ? next?.journey.trainCode : journey.trainCode) ?? 'this train'}. Choose ${context.passengers.length} seat${context.passengers.length > 1 ? 's' : ''}.`}
                onToggle={(seatNo) => send({ type: 'TOGGLE_SEAT', seatNo })}
              />
            )}
          </Card>
          <Card>
            {context.passengers.map((name, index) => (
              <Text key={index} style={styles.assignment}>
                {name || `Passenger ${index + 1}`}: {chosen[index] ? `seat ${chosen[index]}` : 'not chosen'}
                {next && !showingSecond && context.seats2[index]
                  ? ` · next train ${context.seats2[index]}`
                  : ''}
              </Text>
            ))}
            {context.notice ? (
              <Text accessibilityLiveRegion="polite" style={styles.notice}>
                {context.notice}
              </Text>
            ) : null}
            <Text style={styles.total}>
              Total {fare + (next?.fare ?? 0) ? `${context.passengers.length} × fare` : ''}
            </Text>
            <Button
              label={showingSecond ? 'Back to the first train' : 'Back to names'}
              tone="secondary"
              disabled={value === 'holding'}
              onPress={() => send({ type: 'BACK' })}
            />
            <Button
              label={
                value === 'holding'
                  ? 'Holding seats…'
                  : next && !showingSecond
                    ? `Choose seats on ${next.journey.trainCode}`
                    : next
                      ? `Hold both trains for ${HOLD_MINUTES} min`
                      : `Hold ${context.passengers.length > 1 ? `${context.passengers.length} seats` : 'seat'} for ${HOLD_MINUTES} min`
              }
              busy={value === 'holding'}
              disabled={!online || soldOut}
              onPress={() => send({ type: 'SUBMIT' })}
            />
          </Card>
        </View>
      )}
      <Text style={styles.hint}>Guide fare {formatMoney(total)}. The hold uses the server fare.</Text>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  gap: { gap: 12 },
  journey: { fontSize: 16, fontWeight: '700', color: colors.brand800 },
  nameRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    justifyContent: 'center',
    backgroundColor: colors.white,
  },
  chipOn: { backgroundColor: colors.brand700, borderColor: colors.brand700 },
  chipText: { color: colors.text, fontWeight: '600' },
  chipTextOn: { color: colors.white },
  check: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  box: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: colors.brand700, borderColor: colors.brand700 },
  tick: { color: colors.white, fontWeight: '700' },
  checkLabel: { color: colors.text, flex: 1 },
  hint: { color: colors.muted },
  soldOut: { color: colors.danger, fontWeight: '700' },
  assignment: { color: colors.text, fontSize: 16 },
  notice: { color: colors.warning, fontWeight: '600' },
  total: { fontWeight: '700', color: colors.text },
})
