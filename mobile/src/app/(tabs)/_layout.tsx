import { Tabs } from 'expo-router'
import { useSession } from '@/lib/auth'
import { colors } from '@/lib/theme'

export default function TabsLayout() {
  const session = useSession()
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: colors.brand800 },
        headerTintColor: colors.white,
        headerTitleStyle: { fontWeight: '700' },
        tabBarActiveTintColor: colors.brand800,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { backgroundColor: colors.white },
        sceneStyle: { backgroundColor: colors.bg },
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Search' }} />
      <Tabs.Screen name="tickets" options={{ title: 'Tickets' }} />
      <Tabs.Screen name="orders" options={{ title: 'Orders' }} />
      <Tabs.Screen name="account" options={{ title: 'Account' }} />
      <Tabs.Screen name="gate" options={{ title: 'Gate', href: session?.isAdmin ? undefined : null }} />
    </Tabs>
  )
}
