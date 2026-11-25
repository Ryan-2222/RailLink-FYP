import { focusManager, QueryClient } from '@tanstack/react-query'
import { AppState, Platform } from 'react-native'

if (Platform.OS !== 'web') {
  focusManager.setEventListener((setFocused) => {
    const sub = AppState.addEventListener('change', (state) => setFocused(state === 'active'))
    return () => sub.remove()
  })
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, staleTime: 15_000 },
  },
})

export const keys = {
  stations: ['stations'] as const,
  search: (from: string, to: string, date: string, passengers = 0) => ['search', from, to, date, passengers] as const,
  traffic: ['traffic'] as const,
  passengers: (userId: number) => ['passengers', userId] as const,
  favourites: (userId: number) => ['favourites', userId] as const,
  schedule: (id: number) => ['schedule', id] as const,
  seats: (id: number, board: number, alight: number) => ['seats', id, board, alight] as const,
  bookings: (userId: number) => ['bookings', userId] as const,
}
