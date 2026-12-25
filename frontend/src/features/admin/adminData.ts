import type { QueryClient } from '@tanstack/react-query'

export const adminKeys = {
  stations: ['admin', 'stations'] as const,
  trains: ['admin', 'trains'] as const,
  schedules: (date: string) => ['admin', 'schedules', date] as const,
  schedule: (id: number | null) => ['admin', 'schedule', id] as const,
  tickets: ['admin', 'tickets'] as const,
  bookingEvents: (ref: string, date: string) => ['admin', 'booking-events', ref, date] as const,
}

/**
 * A station, train or run edit can change both admin and passenger views.
 * Match by prefix so earlier searches and other dates are refreshed too.
 */
export function invalidateTimetable(client: QueryClient) {
  const prefixes = [
    ['journeys'],
    ['schedule'],
    ['seats'],
    ['admin', 'schedules'],
    ['admin', 'schedule'],
  ]
  for (const queryKey of prefixes) {
    void client.invalidateQueries({ queryKey })
  }
}
