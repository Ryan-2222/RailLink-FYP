import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { authStore, useSession } from './auth'
import { api } from './api/endpoints'
import { type FavouriteTrain, type RecentSearch, type SavedPassenger, type StationPrefs, userData } from './api/userData'
import { toast } from './toast'
import { errorMessage, isOfflineError } from './api/client'
import { wallet } from './wallet'

const persist = { persist: true } as const

export const keys = {
  stations: ['stations'] as const,
  search: (o: string, d: string, date: string, passengers?: number) =>
    ['journeys', o, d, date, passengers ?? 0] as const,
  schedule: (id: number) => ['schedule', id] as const,
  seats: (id: number, board: number, alight: number) => ['seats', id, board, alight] as const,
  bookings: (user: number) => ['bookings', user] as const,
  wallet: (user: number) => ['wallet', user] as const,
  history: (user: number) => ['me', user, 'history'] as const,
  passengers: (user: number) => ['me', user, 'passengers'] as const,
  favourites: (user: number) => ['me', user, 'favourites'] as const,
  prefs: (user: number) => ['me', user, 'prefs'] as const,
}

/* Server data ------------------------------------------------------- */

export function useTraffic() {
  return useQuery({
    queryKey: ['traffic'],
    queryFn: api.traffic,
    staleTime: 15_000,
  })
}

export function useStations() {
  return useQuery({
    queryKey: keys.stations,
    queryFn: api.stations,
    staleTime: 24 * 60 * 60_000,
    meta: persist,
  })
}

export function useSearch(origin: string, destination: string, date: string, passengers?: number) {
  return useQuery({
    queryKey: keys.search(origin, destination, date, passengers),
    queryFn: ({ signal }) => api.search(origin, destination, date, passengers, signal),
    enabled: Boolean(origin && destination && date),
    meta: persist,
  })
}

export function useSchedule(id: number) {
  return useQuery({
    queryKey: keys.schedule(id),
    queryFn: ({ signal }) => api.schedule(id, signal),
    staleTime: 5 * 60_000,
    meta: persist,
  })
}

export function useSeatMap(id: number, board: number, alight: number, live: boolean) {
  return useQuery({
    queryKey: keys.seats(id, board, alight),
    queryFn: ({ signal }) => api.seatMap(id, board, alight, signal),
    enabled: id > 0 && board > 0 && alight > 0,
    staleTime: 0,
    networkMode: 'online',
    refetchInterval: live ? 10_000 : false,
  })
}

export function useBookings() {
  const session = useSession()
  return useQuery({
    queryKey: keys.bookings(session?.userId ?? 0),
    queryFn: ({ signal }) => api.bookings(signal),
    enabled: Boolean(session),
    meta: persist,
  })
}

export function useWallet() {
  const session = useSession()
  const owner = session ? session.userId : authStore.walletOwner()?.userId
  const userId = owner ?? 0
  return useQuery({
    queryKey: keys.wallet(userId),
    queryFn: () => wallet.list(userId),
    enabled: owner !== undefined,
    // IndexedDB, not the network: always run, even offline.
    networkMode: 'always',
    staleTime: Infinity,
  })
}

/* User data with Stale-While-Revalidate reads -------------------------- */

export function useRecentSearches() {
  const session = useSession()
  return useQuery({
    queryKey: keys.history(session?.userId ?? 0),
    queryFn: userData.history,
    enabled: session !== null,
    meta: persist,
    staleTime: 0,
  })
}

export function useSavedPassengers() {
  const session = useSession()
  return useQuery({
    queryKey: keys.passengers(session?.userId ?? 0),
    queryFn: userData.passengers,
    enabled: session !== null,
    meta: persist,
    staleTime: 0,
  })
}

export function useFavourites() {
  const session = useSession()
  return useQuery({
    queryKey: keys.favourites(session?.userId ?? 0),
    queryFn: userData.favourites,
    enabled: session !== null,
    meta: persist,
    staleTime: 0,
  })
}

export function useStationPrefs() {
  const session = useSession()
  return useQuery({
    queryKey: keys.prefs(session?.userId ?? 0),
    queryFn: userData.prefs,
    enabled: session !== null,
    meta: persist,
    staleTime: 0,
  })
}

/* Optimistic mutations -------------------------------------------------- */

function failToast(action: string, error: unknown) {
  toast.error(`${action} failed: ${errorMessage(error)}. Your change was undone.`)
}

/**
 * Generic optimistic list update: apply `change` to the cache now, send the
 * request, roll back to the snapshot if it fails.
 */
function useOptimistic<TVars, TData>(
  queryKey: readonly unknown[],
  mutationFn: (vars: TVars) => Promise<TData>,
  change: (current: TData | undefined, vars: TVars) => TData,
  label: string,
) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn,
    // Queue while offline, send when the connection comes back.
    networkMode: 'offlineFirst',
    retry: (failures, error) => isOfflineError(error) && failures < 3,
    onMutate: async (vars) => {
      await qc.cancelQueries({ queryKey })
      const previous = qc.getQueryData<TData>(queryKey)
      qc.setQueryData<TData>(queryKey, (current) => change(current, vars))
      return { previous }
    },
    onError: (error, _vars, context) => {
      qc.setQueryData(queryKey, context?.previous)
      failToast(label, error)
    },
    onSuccess: (data) => {
      qc.setQueryData(queryKey, data)
    },
  })
}

export function useToggleFavourite() {
  const user = useSession()?.userId ?? 0
  return useOptimistic<{ train: FavouriteTrain; on: boolean }, FavouriteTrain[]>(
    keys.favourites(user),
    ({ train, on }) => userData.setFavourite(train, on),
    (current = [], { train, on }) => {
      const rest = current.filter((f) => f.key !== train.key)
      return on ? [{ ...train, id: -Date.now() }, ...rest] : rest
    },
    'Saving your favourite',
  )
}

export function useSaveStationPrefs() {
  const session = useSession()
  const user = session?.userId ?? 0
  return useOptimistic<StationPrefs, StationPrefs | null>(
    keys.prefs(user),
    // A guest has no /me record. Keep the pick on the form and skip the request,
    // or the 401 rolls the stations back and shows an error toast.
    (prefs) => (session ? userData.savePrefs(prefs) : Promise.resolve(prefs)),
    (_current, prefs) => prefs,
    'Saving your stations',
  )
}

export function useAddRecentSearch() {
  const session = useSession()
  const user = session?.userId ?? 0
  return useOptimistic<RecentSearch, RecentSearch[]>(
    keys.history(user),
    (entry) => (session ? userData.addHistory(entry) : Promise.resolve([entry])),
    (current = [], entry) =>
      [entry, ...current.filter((i) => !(i.origin === entry.origin && i.destination === entry.destination))].slice(0, 6),
    'Saving search history',
  )
}

export function useClearRecentSearches() {
  const user = useSession()?.userId ?? 0
  return useOptimistic<void, RecentSearch[]>(
    keys.history(user),
    () => userData.clearHistory(),
    () => [],
    'Clearing history',
  )
}

export function useAddPassenger() {
  const user = useSession()?.userId ?? 0
  return useOptimistic<{ name: string }, SavedPassenger[]>(
    keys.passengers(user),
    (p) => userData.addPassenger(p),
    (current = [], p) =>
      current.some((x) => x.name.toLowerCase() === p.name.toLowerCase()) ? current : [...current, { id: -Date.now(), name: p.name }],
    'Saving the passenger',
  )
}

export function useRemovePassenger() {
  const user = useSession()?.userId ?? 0
  return useOptimistic<number, SavedPassenger[]>(
    keys.passengers(user),
    (id) => userData.removePassenger(id),
    (current = [], id) => current.filter((p) => p.id !== id),
    'Removing the passenger',
  )
}
