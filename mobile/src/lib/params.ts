export function one(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? ''
  return value ?? ''
}

export function num(value: string | string[] | undefined): number {
  const parsed = Number(one(value))
  return Number.isFinite(parsed) ? parsed : Number.NaN
}
