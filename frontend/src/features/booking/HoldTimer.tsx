import { useEffect, useRef, useState } from 'react'
import { HOLD_MINUTES } from '@/lib/holds'
import { useServerNow } from '@/lib/hooks'
import { countdown, spokenCountdown } from '@/lib/format'
import { serverClock } from '@/lib/serverClock'
import { ClockIcon } from '@/components/icons'
import { cx } from '@/components/ui'

/** Moments at which a screen reader hears the remaining time. */
const ANNOUNCE_AT_S = [300, 120, 60, 30, 10]

export function HoldTimer({ expiresAt, compact = false }: { expiresAt: number; compact?: boolean }) {
  const now = useServerNow()
  const remaining = Math.max(0, expiresAt - now)
  const fraction = Math.min(1, remaining / (HOLD_MINUTES * 60_000))
  const urgent = remaining <= 60_000
  const [announcement, setAnnouncement] = useState('')
  const lastAnnounced = useRef<number | null>(null)

  useEffect(() => {
    const seconds = Math.ceil(remaining / 1000)
    const mark = ANNOUNCE_AT_S.find((s) => seconds <= s && seconds > s - 2)
    if (mark && lastAnnounced.current !== mark) {
      lastAnnounced.current = mark
      setAnnouncement(`${spokenCountdown(mark * 1000)} left to pay before your seats are released.`)
    }
  }, [remaining])

  const uncertainty = serverClock.uncertainty()

  if (compact) {
    return (
      <span className={cx('inline-flex items-center gap-1 font-mono font-semibold tabular-nums', urgent ? 'text-red-700' : 'text-amber-900')}>
        <ClockIcon className="size-4" />
        <span role="timer" aria-label={`${spokenCountdown(remaining)} left`}>
          {countdown(remaining)}
        </span>
      </span>
    )
  }

  return (
    <section
      aria-labelledby="hold-timer-title"
      className={cx('rounded-2xl p-4 ring-1 ring-inset', urgent ? 'bg-red-50 ring-red-300' : 'bg-amber-50 ring-amber-300')}
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 id="hold-timer-title" className={cx('text-sm font-semibold', urgent ? 'text-red-800' : 'text-amber-900')}>
            Seats held for you
          </h2>
          <p className="text-sm text-slate-700">Pay before the timer ends or the seats go back on sale.</p>
        </div>
        <p
          role="timer"
          aria-label={`${spokenCountdown(remaining)} left`}
          className={cx('font-mono text-3xl font-bold tabular-nums', urgent ? 'text-red-700' : 'text-amber-900')}
        >
          {countdown(remaining)}
        </p>
      </div>
      <div
        className="mt-3 h-2 overflow-hidden rounded-full bg-white/80"
        role="progressbar"
        aria-label="Hold time remaining"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
      >
        <div
          className={cx('h-full rounded-full transition-[width] duration-1000 ease-linear', urgent ? 'bg-red-600' : 'bg-amber-600')}
          style={{ width: `${fraction * 100}%` }}
        />
      </div>
      <p className="mt-2 text-xs text-slate-600">
        {uncertainty === null
          ? 'Timed by this device until the server clock is reached.'
          : `Synced to the server clock (±${(uncertainty / 1000).toFixed(1)} s).`}
      </p>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </section>
  )
}
