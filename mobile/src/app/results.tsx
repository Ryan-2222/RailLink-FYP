import { useLayoutEffect } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useNavigation, useRouter, useLocalSearchParams } from 'expo-router'
import { HoldBanner } from '@/components/HoldWatcher'
import { Alert, Button, Card, Loading } from '@/components/ui'
import { errorMessage } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { bookHref, type JourneyOffer } from '@/lib/journeys'
import { one } from '@/lib/params'
import { useSearch, useStations } from '@/lib/queries'
import { addDays, durationMinutes, formatDuration, formatLongDate, formatMoney, hhmm, nowLocalStamp, todayIso } from '@/lib/rail'
import { stationLabel } from '@/lib/stations'
import { colors, space } from '@/lib/theme'

export default function ResultsScreen() {
  const params = useLocalSearchParams<{ from?: string; to?: string; date?: string }>()
  const from = one(params.from)
  const to = one(params.to)
  const date = one(params.date) || todayIso()
  const stations = useStations()
  const results = useSearch(from, to, date)
  const session = useSession()
  const router = useRouter()
  const navigation = useNavigation()
  const name = (code: string) => stationLabel(stations.data?.find((station) => station.code === code)?.name ?? code)

  useLayoutEffect(() => {
    navigation.setOptions({ title: `${name(from)} to ${name(to)}` })
  }, [navigation, from, to, stations.data])

  const setDate = (next: string) => {
    router.setParams({ date: next })
  }

  const offers = results.data ?? []

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <HoldBanner />
      <Text style={styles.date}>{formatLongDate(date)}</Text>
      <View style={styles.row}>
        <Button label="Previous day" tone="secondary" disabled={date <= todayIso()} onPress={() => setDate(addDays(date, -1))} />
        <Button label="Next day" tone="secondary" onPress={() => setDate(addDays(date, 1))} />
      </View>
      {results.isPending ? (
        <Loading label="Searching trains" />
      ) : results.isError ? (
        <Alert title="Search failed">{errorMessage(results.error)}</Alert>
      ) : offers.length === 0 ? (
        <Alert tone="warning" title="No trains on this date">
          Try another day, or check that the train calls at both stations.
        </Alert>
      ) : (
        offers.map((offer) => (
          <JourneyCard
            key={offer.legs.map((leg) => `${leg.schedule_id}-${leg.board_station_id}`).join('+')}
            offer={offer}
            onBook={() => {
              const next = bookHref(offer)
              if (!session) router.push({ pathname: '/login', params: { next } })
              else router.push(next)
            }}
          />
        ))
      )}
    </ScrollView>
  )
}

function JourneyCard({ offer, onBook }: { offer: JourneyOffer; onBook: () => void }) {
  const first = offer.legs[0]
  const transfer = offer.legs.length > 1
  const minutes = durationMinutes(offer.depart_at, offer.arrive_at)
  const departed = Boolean(offer.depart_at && offer.depart_at.slice(0, 16) <= nowLocalStamp())
  const remaining = Math.min(...offer.legs.map((leg) => leg.remaining_seats))
  const soldOut = remaining <= 0
  const few = remaining <= 5
  const codes = offer.legs.map((leg) => leg.train_code).join(' + ')
  const bookLabel = transfer
    ? `Book ${codes} at ${hhmm(offer.depart_at)}, change at ${stationLabel(offer.interchange)}`
    : `Book ${first.train_code} at ${hhmm(offer.depart_at)}`
  return (
    <Card>
      <View style={styles.titleRow}>
        {transfer ? <Text style={styles.badge}>1 change</Text> : null}
        <Text style={styles.code}>{codes}</Text>
      </View>
      {transfer ? (
        <Text style={styles.change}>
          Change at {stationLabel(offer.interchange)}
          {offer.wait_minutes != null ? ` · wait ${offer.wait_minutes} min` : ''}
        </Text>
      ) : null}
      <View style={styles.times}>
        <View style={styles.timeCol}>
          <Text style={styles.time}>{hhmm(offer.depart_at)}</Text>
          <Text style={styles.place}>{stationLabel(offer.origin)}</Text>
        </View>
        <Text style={styles.duration}>{formatDuration(minutes)}</Text>
        <View style={styles.timeCol}>
          <Text style={[styles.time, styles.right]}>{hhmm(offer.arrive_at)}</Text>
          <Text style={[styles.place, styles.right]}>{stationLabel(offer.destination)}</Text>
        </View>
      </View>
      {transfer
        ? offer.legs.map((leg) => (
            <Text key={`${leg.schedule_id}-${leg.board_station_id}`} style={styles.leg}>
              {leg.train_code} · {hhmm(leg.depart_at)} {stationLabel(leg.origin)} → {hhmm(leg.arrive_at)} {stationLabel(leg.destination)}
            </Text>
          ))
        : null}
      <View style={styles.row}>
        <View>
          <Text style={styles.fare}>{formatMoney(offer.fare)}</Text>
          <Text style={{ color: soldOut ? colors.danger : few ? colors.warning : colors.muted }}>
            {soldOut ? 'Sold out' : `${remaining} seats left`}
          </Text>
        </View>
        {departed || soldOut ? (
          <Text style={styles.closed}>{departed ? 'Departed' : 'Sold out'}</Text>
        ) : (
          <Pressable accessibilityRole="button" accessibilityLabel={bookLabel} onPress={onBook} style={styles.book}>
            <Text style={styles.bookText}>Book</Text>
          </Pressable>
        )}
      </View>
    </Card>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  date: { fontSize: 18, fontWeight: '700', color: colors.text },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  badge: { backgroundColor: colors.amberBg, color: '#78350f', fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' },
  code: { fontSize: 18, fontWeight: '700', color: colors.brand800 },
  change: { color: '#78350f', fontWeight: '600' },
  times: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  timeCol: { flex: 1 },
  time: { fontSize: 20, fontWeight: '700', color: colors.text },
  right: { textAlign: 'right' },
  place: { color: colors.muted },
  duration: { color: colors.muted, fontWeight: '600' },
  leg: { color: colors.text },
  fare: { fontSize: 18, fontWeight: '700', color: colors.text },
  closed: { color: colors.muted, fontWeight: '700' },
  book: { minHeight: space.tap, minWidth: 88, borderRadius: 12, backgroundColor: colors.brand700, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  bookText: { color: colors.white, fontWeight: '700', fontSize: 16 },
})
