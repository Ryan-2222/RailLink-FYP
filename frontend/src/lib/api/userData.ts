/**
 * Per-user data: saved passengers, favourite trains, search history, and the
 * stations last picked on the home screen. All of it lives on the server
 * under /me, and the query cache keeps a copy on the device.
 */

import { request } from './client'

export interface RecentSearch {
  origin: string
  destination: string
  date: string
  at: number
}

export interface SavedPassenger {
  id: number
  name: string
}

export interface FavouriteTrain {
  id: number
  key: string
  trainCode: string
  origin: string
  destination: string
}

export interface StationPrefs {
  origin: string
  destination: string
}

interface SearchHistoryRow {
  origin: string
  destination: string
  date: string
  at: string
}

interface FavouriteRow {
  id: number
  train_code: string
  origin: string
  destination: string
}

const toSearch = (row: SearchHistoryRow): RecentSearch => ({
  origin: row.origin,
  destination: row.destination,
  date: row.date,
  at: Date.parse(row.at),
})

const toFavourite = (row: FavouriteRow): FavouriteTrain => ({
  id: row.id,
  key: favouriteKey(row.train_code, row.origin, row.destination),
  trainCode: row.train_code,
  origin: row.origin,
  destination: row.destination,
})

export const userData = {
  history: async () => (await request<SearchHistoryRow[]>('/me/search-history')).map(toSearch),
  addHistory: async (entry: RecentSearch) =>
    (await request<SearchHistoryRow[]>('/me/search-history', {
      method: 'POST',
      body: { origin: entry.origin, destination: entry.destination, date: entry.date },
    })).map(toSearch),
  clearHistory: async () => {
    await request<void>('/me/search-history', { method: 'DELETE' })
    return [] as RecentSearch[]
  },

  passengers: () => request<SavedPassenger[]>('/me/passengers'),
  addPassenger: async (passenger: { name: string }) => {
    await request<SavedPassenger>('/me/passengers', { method: 'POST', body: { name: passenger.name } })
    return request<SavedPassenger[]>('/me/passengers')
  },
  removePassenger: async (id: number) => {
    await request<void>(`/me/passengers/${id}`, { method: 'DELETE' })
    return request<SavedPassenger[]>('/me/passengers')
  },

  favourites: async () => (await request<FavouriteRow[]>('/me/favourites')).map(toFavourite),
  setFavourite: async (train: { trainCode: string; origin: string; destination: string }, on: boolean) => {
    const body = { train_code: train.trainCode, origin: train.origin, destination: train.destination }
    if (on) await request<FavouriteRow>('/me/favourites', { method: 'PUT', body })
    else await request<void>('/me/favourites', { method: 'DELETE', body })
    return (await request<FavouriteRow[]>('/me/favourites')).map(toFavourite)
  },

  prefs: () => request<StationPrefs | null>('/me/preferences'),
  savePrefs: (prefs: StationPrefs) => request<StationPrefs>('/me/preferences', { method: 'PUT', body: prefs }),
}

export const favouriteKey = (trainCode: string, origin: string, destination: string) =>
  `${trainCode}|${origin}|${destination}`
