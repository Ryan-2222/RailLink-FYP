import { useEffect, useState, useSyncExternalStore } from 'react'
import { serverClock } from './serverClock'

function subscribeOnline(listener: () => void) {
  window.addEventListener('online', listener)
  window.addEventListener('offline', listener)
  return () => {
    window.removeEventListener('online', listener)
    window.removeEventListener('offline', listener)
  }
}

export function useOnline() {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine)
}

/** True while the CSS media query matches. Used where a layout needs different content, not only different styles. */
export function useMediaQuery(query: string) {
  return useSyncExternalStore(
    (listener) => {
      const list = window.matchMedia(query)
      list.addEventListener('change', listener)
      return () => list.removeEventListener('change', listener)
    },
    () => window.matchMedia(query).matches,
  )
}

export const DESKTOP = '(min-width: 64rem)'

export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · RailLink`
  }, [title])
}

/**
 * Server time, re-rendered on each server-second boundary. Derived from the
 * absolute clock every tick rather than by counting down, so a throttled
 * background tab or a sleeping phone shows the right value on wake.
 */
export function useServerNow(enabled = true) {
  const [now, setNow] = useState(() => serverClock.now())
  useEffect(() => {
    if (!enabled) return
    let timer: ReturnType<typeof setTimeout>
    const tick = () => {
      const current = serverClock.now()
      setNow(current)
      timer = setTimeout(tick, 1000 - (current % 1000) + 5)
    }
    tick()
    const unsubscribe = serverClock.subscribe(() => setNow(serverClock.now()))
    const onVisible = () => document.visibilityState === 'visible' && setNow(serverClock.now())
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearTimeout(timer)
      unsubscribe()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled])
  return now
}
