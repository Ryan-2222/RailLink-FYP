import { useEffect, useSyncExternalStore } from 'react'
import { AppState, Platform, View } from 'react-native'
import { Stack } from 'expo-router'
import { QueryClientProvider } from '@tanstack/react-query'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { HoldWatcher } from '@/components/HoldWatcher'
import { admission } from '@/lib/admission'
import { syncServerClock } from '@/lib/api'
import { authStore } from '@/lib/auth'
import { deviceStore, hydrateDevice } from '@/lib/device'
import { queryClient } from '@/lib/queryClient'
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
    const onActive = () => {
      authStore.checkExpiry()
      void syncServerClock()
    }
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') onActive()
    })
    if (Platform.OS === 'web') {
      const onStorage = (event: StorageEvent) => {
        if (event.key === 'raillink.token' || event.key === null) void authStore.hydrate()
      }
      window.addEventListener('storage', onStorage)
      window.addEventListener('focus', onActive)
      return () => {
        sub.remove()
        window.removeEventListener('storage', onStorage)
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
