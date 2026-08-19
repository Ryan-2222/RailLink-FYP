/**
 * The backend sends naive local times ("2026-10-20T08:15:00") for the
 * railway's own time zone. They are formatted from their parts, never through
 * the device time zone, so a traveller's phone set to another zone still sees
 * the timetable time.
 */

export function hhmm(value: string | null | undefined): string {
  return value ? value.slice(11, 16) : '--:--'
}

function partsToUtc(value: string): number {
  return Date.parse(`${value.slice(0, 19)}Z`)
}

export function durationMinutes(from: string | null, to: string | null): number | null {
  if (!from || !to) return null
  return Math.round((partsToUtc(to) - partsToUtc(from)) / 60_000)
}

export function formatDuration(minutes: number | null): string {
  if (minutes === null) return ''
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return h ? `${h}h ${m.toString().padStart(2, '0')}m` : `${m} min`
}

export function spokenDuration(minutes: number | null): string {
  if (minutes === null) return ''
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return [h && `${h} hour${h > 1 ? 's' : ''}`, m && `${m} minute${m > 1 ? 's' : ''}`].filter(Boolean).join(' ')
}

const dateFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const longDateFmt = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

export function formatDate(isoDate: string): string {
  return dateFmt.format(new Date(`${isoDate.slice(0, 10)}T00:00:00Z`))
}

export function formatLongDate(isoDate: string): string {
  return longDateFmt.format(new Date(`${isoDate.slice(0, 10)}T00:00:00Z`))
}

export function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Device wall-clock time in the backend's naive format, e.g. "2026-10-20T13:05". */
export function nowLocalStamp(): string {
  const now = new Date()
  return `${todayIso()}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
}

export function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

const money = new Intl.NumberFormat('en-HK', { style: 'currency', currency: 'HKD', minimumFractionDigits: 0, maximumFractionDigits: 2 })

export function formatMoney(value: string | number): string {
  return money.format(Number(value))
}

export function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export function spokenCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return [m && `${m} minute${m === 1 ? '' : 's'}`, s && `${s} second${s === 1 ? '' : 's'}`].filter(Boolean).join(' ') || '0 seconds'
}
