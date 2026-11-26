import { useState, type ReactNode } from 'react'
import { Pressable, Text, type ColorValue } from 'react-native'
import { Tabs } from 'expo-router'
import { ChatSheet } from '@/components/ChatSheet'
import { AccountTabIcon, GateTabIcon, OrdersTabIcon, SearchTabIcon, TicketsTabIcon, type TabIconProps } from '@/components/TabIcons'
import { useSession } from '@/lib/auth'
import { colors } from '@/lib/theme'

function tint(color: ColorValue): string {
  return typeof color === 'string' ? color : colors.brand800
}

function tab(title: string, Icon: (props: TabIconProps) => ReactNode) {
  return {
    title,
    tabBarAccessibilityLabel: title,
    tabBarIcon: ({ color, size }: { color: ColorValue; size: number }) => <Icon color={tint(color)} size={size} />,
  }
}

export default function TabsLayout() {
  const session = useSession()
  const [chatOpen, setChatOpen] = useState(false)
  return (
    <>
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: colors.brand800 },
        headerTintColor: colors.white,
        headerTitleStyle: { fontWeight: '700' },
        tabBarActiveTintColor: colors.brand800,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { backgroundColor: colors.white },
        sceneStyle: { backgroundColor: colors.bg },
        headerRight: () =>
          session ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Booking assistant"
              onPress={() => setChatOpen(true)}
              style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 16 }}
            >
              <Text style={{ color: colors.white, fontWeight: '700' }}>Assistant</Text>
            </Pressable>
          ) : null,
      }}
    >
      <Tabs.Screen name="index" options={tab('Search', SearchTabIcon)} />
      <Tabs.Screen name="tickets" options={tab('Tickets', TicketsTabIcon)} />
      <Tabs.Screen name="orders" options={tab('Orders', OrdersTabIcon)} />
      <Tabs.Screen name="account" options={tab('Account', AccountTabIcon)} />
      <Tabs.Screen name="gate" options={{ ...tab('Gate', GateTabIcon), href: session?.isAdmin ? undefined : null }} />
    </Tabs>
    {session ? <ChatSheet visible={chatOpen} onClose={() => setChatOpen(false)} /> : null}
    </>
  )
}
