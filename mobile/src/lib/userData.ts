/** Favourite identity matches the web: train code plus the two station codes. */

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

interface FavouriteRow {
  id: number
  train_code: string
  origin: string
  destination: string
}

export function favouriteKey(trainCode: string, origin: string, destination: string): string {
  return `${trainCode}|${origin}|${destination}`
}

export function toFavourite(row: FavouriteRow): FavouriteTrain {
  return {
    id: row.id,
    key: favouriteKey(row.train_code, row.origin, row.destination),
    trainCode: row.train_code,
    origin: row.origin,
    destination: row.destination,
  }
}

export function parseFavourites(payload: unknown): FavouriteTrain[] {
  if (!Array.isArray(payload)) return []
  return payload.flatMap((row) => {
    if (!row || typeof row !== 'object') return []
    const item = row as FavouriteRow
    if (typeof item.id !== 'number' || typeof item.train_code !== 'string') return []
    if (typeof item.origin !== 'string' || typeof item.destination !== 'string') return []
    return [toFavourite(item)]
  })
}

export function parsePassengers(payload: unknown): SavedPassenger[] {
  if (!Array.isArray(payload)) return []
  return payload.flatMap((row) => {
    if (!row || typeof row !== 'object') return []
    const item = row as SavedPassenger
    if (typeof item.id !== 'number' || typeof item.name !== 'string' || !item.name.trim()) return []
    return [{ id: item.id, name: item.name }]
  })
}
