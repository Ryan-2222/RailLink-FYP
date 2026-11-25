import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { useSession } from './auth'
import { keys } from './queryClient'

export function useStations() {
  return useQuery({
    queryKey: keys.stations,
    queryFn: api.stations,
    staleTime: 24 * 60 * 60_000,
  })
}

export function useSearch(origin: string, destination: string, date: string, passengers?: number) {
  return useQuery({
    queryKey: keys.search(origin, destination, date, passengers ?? 0),
    queryFn: ({ signal }) => api.searchJourneys(origin, destination, date, passengers, signal),
    enabled: Boolean(origin && destination && date),
  })
}

export function useTraffic() {
  return useQuery({
    queryKey: keys.traffic,
    queryFn: api.traffic,
    staleTime: 30_000,
  })
}

export function useSavedPassengers() {
  const session = useSession()
  return useQuery({
    queryKey: keys.passengers(session?.userId ?? 0),
    queryFn: api.passengers,
    enabled: Boolean(session),
  })
}

export function useFavourites() {
  const session = useSession()
  return useQuery({
    queryKey: keys.favourites(session?.userId ?? 0),
    queryFn: api.favourites,
    enabled: Boolean(session),
  })
}

export function useSchedule(id: number) {
  return useQuery({
    queryKey: keys.schedule(id),
    queryFn: ({ signal }) => api.schedule(id, signal),
    enabled: Number.isFinite(id) && id > 0,
  })
}

export function useSeatMap(id: number, board: number, alight: number, live: boolean) {
  return useQuery({
    queryKey: keys.seats(id, board, alight),
    queryFn: ({ signal }) => api.seatMap(id, board, alight, signal),
    enabled: live && id > 0 && board > 0 && alight > 0,
    refetchInterval: live ? 10_000 : false,
  })
}

export function useBookings() {
  const session = useSession()
  return useQuery({
    queryKey: keys.bookings(session?.userId ?? 0),
    queryFn: ({ signal }) => api.bookings(signal),
    enabled: Boolean(session),
  })
}
