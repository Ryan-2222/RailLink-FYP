import { useLayoutEffect } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useNavigation, useRouter, useLocalSearchParams } from 'expo-router'
import { HoldBanner } from '@/components/HoldWatcher'
import { Alert, Button, Card, Loading } from '@/components/ui'
import { errorMessage } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { one } from '@/lib/params'
import { useSearch, useStations } from '@/lib/queries'
import {
  addDays,
  durationMinutes,
  formatDuration,
  formatLongDate,
  formatMoney,
  hhmm,
  nowLocalStamp,
  todayIso,
  type Segment,
} from '@/lib/rail'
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
  const name = (code: string) => stations.data?.find((station) => station.code === code)?.name ?? code

  useLayoutEffect(() => {
    navigation.setOptions({ title: `${name(from)} to ${name(to)}` })
  }, [navigation, from, to, stations.data])

  const setDate = (next: string) => {
    router.setParams({ date: next })
  }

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
        <Alert title="Search failed">
          {errorMessage(results.error)}
        </Alert>
      ) : results.data.length === 0 ? (
        <Alert tone="warning" title="No trains on this date">
          Try another day, or check that the train calls at both stations.
        </Alert>
      ) : (
        results.data.map((segment) => (
          <TrainCard
            key={segment.schedule_id}
            segment={segment}
            onBook={() => {
              const next = `/book/${segment.schedule_id}?board=${segment.board_station_id}&alight=${segment.alight_station_id}`
              if (!session) router.push({ pathname: '/login', params: { next } })
              else router.push(next)
            }}
          />
        ))
      )}
    </ScrollView>
  )
}

function TrainCard({ segment, onBook }: { segment: Segment; onBook: () => void }) {
  const minutes = durationMinutes(segment.depart_at, segment.arrive_at)
  const departed = Boolean(segment.depart_at && segment.depart_at.slice(0, 16) <= nowLocalStamp())
  const soldOut = segment.remaining_seats === 0
  const few = (segment.remaining_seats ?? 99) <= 5
  return (
    <Card>
      <Text style={styles.code}>{segment.train_code}</Text>
      <View style={styles.times}>
        <View>
          <Text style={styles.time}>{hhmm(segment.depart_at)}</Text>
          <Text style={styles.place}>{segment.origin}</Text>
        </View>
        <Text style={styles.duration}>{formatDuration(minutes)}</Text>
        <View>
          <Text style={[styles.time, styles.right]}>{hhmm(segment.arrive_at)}</Text>
          <Text style={[styles.place, styles.right]}>{segment.destination}</Text>
        </View>
      </View>
      <Text style={styles.path}>{segment.path.split(' - ').join(' → ')}</Text>
      <View style={styles.row}>
        <View>
          <Text style={styles.fare}>{formatMoney(segment.fare)}</Text>
          <Text style={{ color: soldOut ? colors.danger : few ? colors.warning : colors.muted }}>
            {soldOut ? 'Sold out' : `${segment.remaining_seats} seats left`}
          </Text>
        </View>
        {departed || soldOut ? (
          <Text style={styles.closed}>{departed ? 'Departed' : 'Sold out'}</Text>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Book ${segment.train_code} at ${hhmm(segment.depart_at)}`}
            onPress={onBook}
            style={styles.book}
          >
            <Text style={styles.bookText}>Book</Text>
          </Pressable>
        )}
      </View>
    </Card>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  date: { color: colors.muted },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  code: { fontWeight: '700', color: colors.muted },
  times: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  time: { fontSize: 24, fontWeight: '700', color: colors.text },
  place: { color: colors.muted },
  duration: { color: colors.muted },
  right: { textAlign: 'right' },
  path: { color: colors.muted, fontSize: 13 },
  fare: { fontSize: 20, fontWeight: '700', color: colors.text },
  closed: { color: colors.muted, fontWeight: '700' },
  book: { minHeight: space.tap, minWidth: 88, borderRadius: 12, backgroundColor: colors.brand700, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  bookText: { color: colors.white, fontWeight: '700' },
})
