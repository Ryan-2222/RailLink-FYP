/** The web search sends a party of 1 to 5. Anything else is omitted so the server does not filter. */

export function partySize(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  if (!Number.isInteger(number) || number < 1 || number > 5) return undefined
  return number
}

export function journeySearchPath(origin: string, destination: string, date: string, passengers?: number): string {
  const params = new URLSearchParams({ origin, destination, date })
  const party = partySize(passengers)
  if (party != null) params.set('passengers', String(party))
  return `/journeys/search?${params.toString()}`
}
