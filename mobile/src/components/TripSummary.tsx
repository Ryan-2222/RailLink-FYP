import { StyleSheet, Text, View } from 'react-native'
import type { TripView } from '@/lib/journeys'
import { hhmm } from '@/lib/rail'
import { stationLabel } from '@/lib/stations'
import { colors } from '@/lib/theme'

/** One train stays one line. A change lists both legs and the wait. */
export function TripSummary({ trip }: { trip: TripView }) {
  if (!trip.transfer) {
    const leg = trip.legs[0]
    return (
      <Text style={styles.direct}>
        {(leg?.trainCode || trip.trainCode) || 'Train'} · {stationLabel(trip.origin)} to {stationLabel(trip.destination)}
      </Text>
    )
  }
  return (
    <View style={styles.block} accessibilityLabel={`Change at ${stationLabel(trip.interchange)}, wait ${trip.waitMinutes ?? 0} minutes`}>
      <Text style={styles.change}>
        1 change at {stationLabel(trip.interchange)}
        {trip.waitMinutes != null ? ` · wait ${trip.waitMinutes} min` : ''}
      </Text>
      {trip.legs.map((leg, index) => (
        <View key={`${leg.trainCode}-${leg.origin}-${index}`} style={styles.leg}>
          <Text style={styles.code}>{leg.trainCode}</Text>
          <Text style={styles.when}>
            {hhmm(leg.departAt)} {stationLabel(leg.origin)} → {hhmm(leg.arriveAt)} {stationLabel(leg.destination)}
          </Text>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  direct: { fontSize: 16, fontWeight: '700', color: colors.brand800 },
  block: { gap: 6 },
  change: { color: '#78350f', fontWeight: '700' },
  leg: { gap: 2 },
  code: { color: colors.brand800, fontWeight: '700' },
  when: { color: colors.text },
})
