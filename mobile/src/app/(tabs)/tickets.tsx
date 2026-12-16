import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { Alert } from '@/components/ui'
import { OnlineTickets } from '@/components/OnlineTickets'
import { tripFromTickets } from '@/lib/journeys'
import { formatDate, hhmm, todayIso, type BoardingPass } from '@/lib/rail'
import { stationLabel } from '@/lib/stations'
import { colors, space } from '@/lib/theme'

export default function TicketsScreen() {
  return <OnlineTickets next="/tickets">{(tickets) => <TicketList tickets={tickets} />}</OnlineTickets>
}

function TicketList({ tickets }: { tickets: BoardingPass[] }) {
  const today = todayIso()
  const upcoming = tickets.filter((ticket) => ticket.serviceDate >= today)
  const past = tickets.filter((ticket) => ticket.serviceDate < today).reverse()

  return (
    <ScrollView contentContainerStyle={styles.page}>
      {tickets.length === 0 ? (
        <Alert tone="warning" title="No paid tickets yet">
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
  tickets: BoardingPass[]
}) {
  const router = useRouter()
  return (
    <View style={styles.group}>
      <Text accessibilityRole="header" style={styles.heading}>
        {title}
      </Text>
      {groupTickets(tickets).map((cluster) => {
        const trip = tripFromTickets(
          cluster.map((ticket) => ({
            id: ticket.ticketId,
            schedule_id: ticket.scheduleId,
            train_code: ticket.trainCode,
            service_date: ticket.serviceDate,
            origin: ticket.origin,
            destination: ticket.destination,
            depart_at: ticket.departAt,
            arrive_at: ticket.arriveAt,
            seat_no: ticket.seatNo,
            passenger_name: ticket.passengerName,
          })),
        )
        if (!trip.transfer) {
          return cluster.map((ticket) => (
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
                {hhmm(ticket.departAt)} {stationLabel(ticket.origin)} to {hhmm(ticket.arriveAt)} {stationLabel(ticket.destination)}
              </Text>
              <Text style={styles.meta}>{ticket.passengerName}</Text>
            </Pressable>
          ))
        }
        return (
          <View key={cluster[0].bookingRef} style={styles.card}>
            <Text style={styles.title}>
              Change at {stationLabel(trip.interchange)}
              {trip.waitMinutes != null ? ` · wait ${trip.waitMinutes} min` : ''}
            </Text>
            {trip.legs.map((leg) => (
              <View key={leg.trainCode + leg.origin} style={styles.leg}>
                <Text style={styles.meta}>
                  {leg.trainCode} · {hhmm(leg.departAt)} {stationLabel(leg.origin)} → {hhmm(leg.arriveAt)} {stationLabel(leg.destination)}
                </Text>
                {leg.seats.map((seat) => {
                  const ticket = cluster.find((item) => item.passengerName === seat.passenger && item.seatNo === seat.seat && item.trainCode === leg.trainCode)
                  if (!ticket) return null
                  return (
                    <Pressable
                      key={ticket.ticketId}
                      accessibilityRole="button"
                      accessibilityLabel={`${ticket.trainCode}, ${formatDate(ticket.serviceDate)}, seat ${ticket.seatNo}, ${ticket.passengerName}`}
                      onPress={() => router.push(`/ticket/${ticket.ticketId}`)}
                      style={styles.seatLink}
                    >
                      <Text style={styles.link}>
                        {ticket.passengerName} · seat {ticket.seatNo}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>
            ))}
          </View>
        )
      })}
    </View>
  )
}

function groupTickets<T extends { bookingRef: string }>(tickets: T[]): T[][] {
  const order: string[] = []
  const byRef = new Map<string, T[]>()
  for (const ticket of tickets) {
    const existing = byRef.get(ticket.bookingRef)
    if (existing) existing.push(ticket)
    else {
      order.push(ticket.bookingRef)
      byRef.set(ticket.bookingRef, [ticket])
    }
  }
  return order.map((ref) => byRef.get(ref) ?? [])
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  group: { gap: 8 },
  heading: { fontSize: 18, fontWeight: '700', color: colors.text },
  card: { backgroundColor: colors.white, borderRadius: 16, padding: 16, gap: 4, borderWidth: 1, borderColor: colors.line, minHeight: space.tap },
  title: { fontSize: 16, fontWeight: '700', color: colors.text },
  meta: { color: colors.muted },
  leg: { gap: 2, marginTop: 6 },
  seatLink: { minHeight: space.tap, justifyContent: 'center' },
  link: { color: colors.brand800, fontWeight: '700' },
})
