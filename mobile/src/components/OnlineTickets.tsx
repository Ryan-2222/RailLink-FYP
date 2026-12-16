import { useQuery } from '@tanstack/react-query'
import { useIsFocused, useRouter } from 'expo-router'
import { useSyncExternalStore, type ReactNode } from 'react'
import { AppState, View } from 'react-native'
import { ticketQuery, type BoardingPass } from '../../../shared/src/tickets'
import { api } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { useOnline } from '@/lib/online'
import { Alert, Button, Loading } from './ui'

function subscribe(listener: () => void) {
  const sub = AppState.addEventListener('change', listener)
  return () => sub.remove()
}

type RenderTickets = (tickets: BoardingPass[]) => ReactNode

export function OnlineTickets({ next, children }: { next: string; children: RenderTickets }) {
  const session = useSession()
  const router = useRouter()
  const focused = useIsFocused()
  const active = useSyncExternalStore(subscribe, () => AppState.currentState === 'active', () => false)
  const online = useOnline(true)

  // Unmount the pass on blur so returning always requires a new response.
  if (!active || !focused) return null
  if (!session) {
    return (
      <View style={{ padding: 16, gap: 12 }}>
        <Alert tone="warning" title="Sign in to see your tickets">
          You need to be signed in and online to open a ticket.
        </Alert>
        <Button label="Sign in" onPress={() => router.push({ pathname: '/login', params: { next } })} />
      </View>
    )
  }
  if (!online) {
    return <Alert tone="warning" title="Connect to view tickets">Check your internet connection and try again.</Alert>
  }
  return <LiveTickets key={session.userId} userId={session.userId}>{children}</LiveTickets>
}

function LiveTickets({ userId, children }: { userId: number; children: RenderTickets }) {
  const tickets = useQuery(ticketQuery(userId, api.bookings))
  if (tickets.isError) {
    return (
      <View style={{ padding: 16, gap: 12 }}>
        <Alert title="Tickets could not be loaded">Check your connection and try again.</Alert>
        <Button label="Try again" onPress={() => void tickets.refetch()} />
      </View>
    )
  }
  if (tickets.isPending || !tickets.isFetchedAfterMount) return <Loading label="Loading tickets" />
  return children(tickets.data)
}
