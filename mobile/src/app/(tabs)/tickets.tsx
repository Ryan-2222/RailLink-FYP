import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { Alert, Button } from '@/components/ui'
import { useOwner } from '@/lib/auth'
import { formatDate, hhmm, todayIso } from '@/lib/rail'
import { colors, space } from '@/lib/theme'
import { useWallet } from '@/lib/wallet'

export default function TicketsScreen() {
  const owner = useOwner()
  const tickets = useWallet()
  const router = useRouter()
  const today = todayIso()

  if (!owner) {
    return (
      <View style={styles.page}>
        <Alert tone="warning" title="Sign in to see your tickets">
          Paid tickets are saved on this device so they open at the gate without a connection.
        </Alert>
        <Button label="Sign in" onPress={() => router.push({ pathname: '/login', params: { next: '/tickets' } })} />
      </View>
    )
  }

  const upcoming = tickets.filter((ticket) => ticket.serviceDate >= today)
  const past = tickets.filter((ticket) => ticket.serviceDate < today).reverse()

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text style={styles.note}>Saved on this device. The QR code is the one the server signed.</Text>
      {tickets.length === 0 ? (
        <Alert tone="warning" title="No tickets on this device yet">
          Tickets appear here as soon as a booking is paid.
        </Alert>
      ) : (
        <>
          {upcoming.length > 0 && <Group title="Upcoming" tickets={upcoming} />}
          {past.length > 0 && <Group title="Past" tickets={past} />}
        </>
      )}
    </ScrollView>
  )
}

function Group({
  title,
  tickets,
}: {
  title: string
  tickets: ReturnType<typeof useWallet>
}) {
  const router = useRouter()
  return (
    <View style={styles.group}>
      <Text accessibilityRole="header" style={styles.heading}>
        {title}
      </Text>
      {tickets.map((ticket) => (
        <Pressable
          key={ticket.ticketId}
          accessibilityRole="button"
          accessibilityLabel={`${ticket.trainCode}, ${formatDate(ticket.serviceDate)}, seat ${ticket.seatNo}, ${ticket.passengerName}`}
          onPress={() => router.push(`/ticket/${ticket.ticketId}`)}
          style={styles.card}
        >
          <Text style={styles.meta}>
            {ticket.trainCode} · {formatDate(ticket.serviceDate)} · seat {ticket.seatNo}
          </Text>
          <Text style={styles.title}>
            {hhmm(ticket.departAt)} {ticket.origin} to {hhmm(ticket.arriveAt)} {ticket.destination}
          </Text>
          <Text style={styles.meta}>{ticket.passengerName}</Text>
        </Pressable>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  note: { color: colors.muted },
  group: { gap: 8 },
  heading: { fontSize: 18, fontWeight: '700', color: colors.text },
  card: { backgroundColor: colors.white, borderRadius: 16, padding: 16, gap: 4, borderWidth: 1, borderColor: colors.line, minHeight: space.tap },
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  meta: { color: colors.muted },
})
