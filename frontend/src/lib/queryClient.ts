import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { QueryClient, type Query } from '@tanstack/react-query'
import { createStore, del, get, set } from 'idb-keyval'
import { ApiError } from './api/client'

const DAY = 24 * 60 * 60_000

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Serve what is cached first, even offline; refetch in the background.
      networkMode: 'offlineFirst',
      staleTime: 30_000,
      gcTime: 7 * DAY,
      retry: (failures, error) => {
        if (error instanceof ApiError && error.status < 500) return false
        return failures < 2
      },
      refetchOnWindowFocus: true,
    },
    mutations: {
      networkMode: 'online',
      retry: false,
    },
  },
})

// Remove the old offline ticket database, even on a signed-out upgrade.
indexedDB.deleteDatabase('raillink-wallet')

const idb = createStore('raillink-cache', 'queries')

export const persister = createAsyncStoragePersister({
  storage: {
    getItem: (key) => get<string>(key, idb).then((value) => value ?? null),
    setItem: (key, value) => set(key, value, idb),
    removeItem: (key) => del(key, idb),
  },
  key: 'raillink-query-cache',
  throttleTime: 1000,
})

export const persistOptions = {
  persister,
  maxAge: 7 * DAY,
  // Older snapshots included bookings with signed ticket codes.
  buster: 'v3',
  dehydrateOptions: {
    // Seat maps go stale in seconds; never restore one from disk.
    shouldDehydrateQuery: (query: Query) => query.state.status === 'success' && query.meta?.persist === true,
  },
}

export async function clearPersistedCache() {
  queryClient.clear()
  await del('raillink-query-cache', idb)
}
