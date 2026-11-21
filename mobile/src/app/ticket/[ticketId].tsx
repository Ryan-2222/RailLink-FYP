import { useKeepAwake } from 'expo-keep-awake'
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import { useLocalSearchParams } from 'expo-router'
import { Alert, Loading } from '@/components/ui'
import { useOwner } from '@/lib/auth'
import { deviceStore } from '@/lib/device'
import { num } from '@/lib/params'
import { durationMinutes, formatDuration, formatLongDate, formatMoney, hhmm } from '@/lib/rail'
import { stationLabel } from '@/lib/stations'
import { colors } from '@/lib/theme'
import { useWallet } from '@/lib/wallet'
import { useSyncExternalStore } from 'react'

export default function TicketScreen() {
  const ready = useSyncExternalStore(deviceStore.subscribe, deviceStore.ready)
  const params = useLocalSearchParams<{ ticketId?: string }>()
  const id = num(params.ticketId)
  const owner = useOwner()
  const tickets = useWallet()
  const ticket = tickets.find((item) => item.ticketId === id && item.userId === owner?.userId)

  if (!ready) return <Loading label="Opening ticket" />
  if (!ticket) {
    return (
      <View style={styles.page}>
        <Alert title="This ticket is not saved on this device">Open Orders while you are online to download it.</Alert>
      </View>
    )
  }

  const minutes = durationMinutes(ticket.departAt, ticket.arriveAt)
  return (
    <ScrollView contentContainerStyle={styles.page}>
      {Platform.OS !== 'web' ? <ScreenAwake /> : null}
      <View style={styles.hero}>
        <Text style={styles.heroMeta}>
          {ticket.trainCode} · {formatLongDate(ticket.serviceDate)}
        </Text>
        <Text style={styles.clock}>{hhmm(ticket.departAt)}</Text>
        <Text style={styles.place}>{stationLabel(ticket.origin)}</Text>
        <Text style={styles.heroMeta}>{formatDuration(minutes) || 'to'}</Text>
        <Text style={styles.clock}>{hhmm(ticket.arriveAt)}</Text>
        <Text style={styles.place}>{stationLabel(ticket.destination)}</Text>
      </View>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel={`Gate QR code for ${ticket.passengerName}, seat ${ticket.seatNo}, booking ${ticket.bookingRef}`}
        style={styles.qr}
      >
        <QRCode value={ticket.qrPayload} size={220} />
      </View>
      <Text style={styles.lead}>Hold the code under the gate reader. Turn your screen brightness up.</Text>
      <Text style={styles.label}>Passenger</Text>
      <Text style={styles.value}>{ticket.passengerName}</Text>
      <Text style={styles.label}>Seat</Text>
      <Text style={styles.value}>{ticket.seatNo}</Text>
      <Text style={styles.label}>Booking</Text>
      <Text style={styles.value}>{ticket.bookingRef}</Text>
      <Text style={styles.label}>Fare</Text>
      <Text style={styles.value}>{formatMoney(ticket.fare)}</Text>
      <Text style={styles.label}>Signed ticket code</Text>
      <Text selectable style={styles.code}>
        {ticket.qrPayload}
      </Text>
    </ScrollView>
  )
}

function ScreenAwake() {
  useKeepAwake()
  return null
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 8 },
  hero: { backgroundColor: colors.brand800, borderRadius: 16, padding: 16, gap: 2 },
  heroMeta: { color: colors.brand100 },
  clock: { color: colors.white, fontSize: 32, fontWeight: '700' },
  place: { color: colors.white, marginBottom: 8 },
  qr: { alignSelf: 'center', backgroundColor: colors.white, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: colors.line },
  lead: { color: colors.muted, textAlign: 'center' },
  label: { color: colors.muted, marginTop: 8 },
  value: { color: colors.text, fontSize: 18, fontWeight: '700' },
  code: { color: colors.text, fontSize: 12 },
})
