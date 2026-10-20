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
