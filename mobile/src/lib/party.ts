/** Search sends a party of 1 to 9. Zero and anything above 9 are left off the request. */

export function partySize(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  if (!Number.isInteger(number) || number < 1 || number > 9) return undefined
  return number
}

export function journeySearchPath(origin: string, destination: string, date: string, passengers?: number): string {
  const params = new URLSearchParams({ origin, destination, date })
  const party = partySize(passengers)
  if (party != null) params.set('passengers', String(party))
  return `/journeys/search?${params.toString()}`
}
