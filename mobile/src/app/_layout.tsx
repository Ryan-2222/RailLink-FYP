import { useEffect } from 'react'
import { AppState, Platform, View } from 'react-native'
import { Stack } from 'expo-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { StatusBar } from 'expo-status-bar'
import { useSyncExternalStore } from 'react'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { HoldWatcher } from '@/components/HoldWatcher'
import { admission } from '@/lib/admission'
import { syncServerClock } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { deviceStore, hydrateDevice } from '@/lib/device'
import { useBookings } from '@/lib/queries'
import { queryClient } from '@/lib/queryClient'
import { walletStore } from '@/lib/wallet'
import { colors } from '@/lib/theme'
import { Loading } from '@/components/ui'

export default function RootLayout() {
  const ready = useSyncExternalStore(deviceStore.subscribe, deviceStore.ready)

  useEffect(() => {
    void hydrateDevice()
    void admission.hydrate()
  }, [])

  useEffect(() => {
    if (!ready) return
    void syncServerClock()
    const onActive = () => void syncServerClock()
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') onActive()
    })
    if (Platform.OS === 'web') {
      window.addEventListener('focus', onActive)
      return () => {
        sub.remove()
        window.removeEventListener('focus', onActive)
      }
    }
    return () => sub.remove()
  }, [ready])

  if (!ready) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, justifyContent: 'center' }}>
        <Loading label="Loading RailLink" />
      </View>
    )
  }

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style="light" />
        <View style={{ flex: 1, backgroundColor: colors.bg }}>
          <WalletSync />
          <Stack
            screenOptions={{
              headerStyle: { backgroundColor: colors.brand800 },
              headerTintColor: colors.white,
              headerTitleStyle: { fontWeight: '700' },
              contentStyle: { backgroundColor: colors.bg },
            }}
          >
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="login" options={{ title: 'Sign in' }} />
            <Stack.Screen name="register" options={{ title: 'Create account' }} />
            <Stack.Screen name="results" options={{ title: 'Trains' }} />
            <Stack.Screen name="book/[scheduleId]" options={{ title: 'Book' }} />
            <Stack.Screen name="checkout/[ref]" options={{ title: 'Pay', headerBackVisible: false }} />
            <Stack.Screen name="ticket/[ticketId]" options={{ title: 'Ticket' }} />
          </Stack>
          <HoldWatcher />
        </View>
      </QueryClientProvider>
    </SafeAreaProvider>
  )
}

/** Keeps the on-device tickets in step with paid bookings from the API. */
function WalletSync() {
  const session = useSession()
  const bookings = useBookings()
  useEffect(() => {
    if (!session || !bookings.data) return
    const paidIds = new Set<number>()
    for (const booking of bookings.data) {
      walletStore.saveBooking(booking, session.userId)
      for (const ticket of booking.tickets) {
        if (ticket.status === 'paid') paidIds.add(ticket.id)
      }
    }
    walletStore.retain(session.userId, paidIds)
  }, [session, bookings.data])
  return null
}
