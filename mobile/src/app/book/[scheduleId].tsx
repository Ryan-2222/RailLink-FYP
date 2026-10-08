import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { Redirect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router'
import { SeatMap } from '@/components/SeatMap'
import { Alert, Button, Card, Field, Loading } from '@/components/ui'
import { ApiError, api, errorMessage, isOfflineError } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { useMachine } from '@/lib/fsm'
import { holdDeadline, holdStore, HOLD_MINUTES } from '@/lib/holds'
import { useOnline } from '@/lib/online'
import { num, one } from '@/lib/params'
import { useSchedule, useSeatMap } from '@/lib/queries'
import { queryClient, keys } from '@/lib/queryClient'
import { conflictSeats, formatMoney, initialSelect, journeyFrom, MAX_PASSENGERS, passengerProblems, segmentFare, segmentIsSoldOut, selectMachine, SOLD_OUT_SENTENCE } from '@/lib/rail'
import { colors } from '@/lib/theme'

export default function BookScreen() {
  const params = useLocalSearchParams<{ scheduleId?: string; board?: string; alight?: string }>()
  const id = num(params.scheduleId)
  const board = num(params.board)
  const alight = num(params.alight)
  const session = useSession()
  const schedule = useSchedule(id)
  const next = `/book/${one(params.scheduleId)}?board=${board}&alight=${alight}`

  if (!session) return <Redirect href={`/login?next=${encodeURIComponent(next)}`} />

  if (schedule.isPending) return <Loading label="Loading train" />
  const journey = schedule.data && journeyFrom(schedule.data, board, alight)
  if (!schedule.data || !journey) {
    return (
      <View style={styles.page}>
        <Alert title="This journey could not be opened">
          {schedule.error ? errorMessage(schedule.error) : 'The train does not run between those stations.'}
        </Alert>
      </View>
    )
  }
  return <Booking journey={journey} fare={segmentFare(schedule.data, board, alight)} userId={session.userId} />
}

function Booking({
  journey,
  fare,
  userId,
}: {
  journey: NonNullable<ReturnType<typeof journeyFrom>>
  fare: number
  userId: number
}) {
  const router = useRouter()
  const navigation = useNavigation()
  const online = useOnline()
  const [showErrors, setShowErrors] = useState(false)
  const [state, send] = useMachine(selectMachine, () => initialSelect(), {
    holding: (ctx, send) => {
      api
        .createBooking(
          {
            schedule_id: journey.scheduleId,
            board_station_id: journey.boardStationId,
            alight_station_id: journey.alightStationId,
            seat_nos: ctx.seats,
            passenger_names: ctx.passengers,
          },
          ctx.idempotencyKey,
        )
        .then(({ data, sentAt }) => send({ type: 'HOLD_OK', booking: data, sentAt }))
        .catch((error: unknown) => {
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
          void queryClient.invalidateQueries({
            queryKey: keys.seats(journey.scheduleId, journey.boardStationId, journey.alightStationId),
          })
        })
    },
    held: (ctx) => {
      const booking = ctx.booking!
      holdStore.add({
        ref: booking.booking_ref,
        userId,
        expiresAt: holdDeadline(booking, ctx.sentAt),
        journey,
        state: 'active',
      })
      queryClient.setQueryData(keys.bookings(userId), (list: unknown) =>
        Array.isArray(list) ? [booking, ...list] : [booking],
      )
      void queryClient.invalidateQueries({ queryKey: ['search'] })
      router.replace(`/checkout/${booking.booking_ref}`)
    },
  })

  const { value, context } = state
  const onSeats = value === 'seats' || value === 'holding'
  const seatMap = useSeatMap(journey.scheduleId, journey.boardStationId, journey.alightStationId, onSeats)
  const soldOut = segmentIsSoldOut(seatMap.data?.seats)
  useEffect(() => {
    if (!seatMap.data) return
    send({ type: 'SEATS_TAKEN', taken: seatMap.data.seats.filter((seat) => seat.taken).map((seat) => seat.seat_no) })
  }, [seatMap.data, send])

  useEffect(() => {
    navigation.setOptions({ title: value === 'passengers' ? 'Passengers' : 'Choose seats' })
  }, [navigation, value])

  const problems = passengerProblems(context.passengers)
  const total = fare * context.passengers.length

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Text style={styles.journey}>
        {journey.trainCode} · {journey.origin} to {journey.destination}
      </Text>
      {!online && (
        <Alert tone="warning" title="You are offline">
          Seats cannot be held without a connection.
        </Alert>
      )}

      {value === 'passengers' && (
        <View style={styles.gap}>
          {context.error && showErrors ? <Alert>{context.error}</Alert> : null}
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
                <Button label="Remove" tone="danger" onPress={() => send({ type: 'REMOVE_PASSENGER', index })} />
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
          <Button
            label="Continue to seats"
            onPress={() => {
              setShowErrors(true)
              send({ type: 'NEXT' })
            }}
          />
        </View>
      )}

      {onSeats && (
        <View style={styles.gap}>
          {context.error ? <Alert>{context.error}</Alert> : null}
          <Text style={styles.hint}>
            Business class is the front rows. Standard class is behind them. A grey seat with a cross is already sold on this part of the journey.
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
              <Alert>{seatMap.error ? errorMessage(seatMap.error) : 'The seat map could not be loaded.'}</Alert>
            ) : (
              <SeatMap
                seats={seatMap.data.seats}
                selected={context.seats}
                conflicts={context.conflicts}
                disabled={value === 'holding' || soldOut}
                label={`Seat map for ${journey.trainCode}. Choose ${context.passengers.length} seat${context.passengers.length > 1 ? 's' : ''}.`}
                onToggle={(seatNo) => send({ type: 'TOGGLE_SEAT', seatNo })}
              />
            )}
          </Card>
          <Card>
            {context.passengers.map((name, index) => (
              <Text key={index} style={styles.assignment}>
                {name || `Passenger ${index + 1}`}: {context.seats[index] ? `seat ${context.seats[index]}` : 'not chosen'}
              </Text>
            ))}
            {context.notice ? (
              <Text accessibilityLiveRegion="polite" style={styles.notice}>
                {context.notice}
              </Text>
            ) : null}
            <Text style={styles.total}>Total {fare ? `${context.passengers.length} × fare` : ''}</Text>
            <Button label="Back to names" tone="secondary" disabled={value === 'holding'} onPress={() => send({ type: 'BACK' })} />
            <Button
              label={
                value === 'holding'
                  ? 'Holding seats…'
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
  hint: { color: colors.muted },
  soldOut: { color: colors.danger, fontWeight: '700' },
  assignment: { color: colors.text, fontSize: 16 },
  notice: { color: colors.warning, fontWeight: '600' },
  total: { fontWeight: '700', color: colors.text },
})
