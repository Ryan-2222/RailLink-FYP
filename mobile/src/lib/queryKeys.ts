const searchRoot = ['search'] as const

export const keys = {
  stations: ['stations'] as const,
  searchRoot,
  search: (from: string, to: string, date: string, passengers = 0) => [...searchRoot, from, to, date, passengers] as const,
  traffic: ['traffic'] as const,
  passengers: (userId: number) => ['passengers', userId] as const,
  favourites: (userId: number) => ['favourites', userId] as const,
  schedule: (id: number) => ['schedule', id] as const,
  seats: (id: number, board: number, alight: number) => ['seats', id, board, alight] as const,
  bookings: (userId: number) => ['bookings', userId] as const,
}
