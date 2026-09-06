import { useEffect, useRef } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router'
import { useSession } from '@/lib/auth'
import { useOnline } from '@/lib/hooks'
import { dismiss, useToasts } from '@/lib/toast'
import { syncServerClock } from '@/lib/api/endpoints'
import { HoldWatcher } from '@/features/booking/HoldWatcher'
import { useWalletSync } from '@/features/tickets/walletSync'
import { ChatIcon, HomeIcon, ListIcon, OfflineIcon, ShieldIcon, TicketIcon, UserIcon, XIcon } from './icons'
import { cx } from './ui'

const tabs = [
  { to: '/', label: 'Search', icon: HomeIcon, end: true },
  { to: '/tickets', label: 'Tickets', icon: TicketIcon },
  { to: '/orders', label: 'Orders', icon: ListIcon },
  { to: '/account', label: 'Account', icon: UserIcon },
]

export function AppShell() {
  const session = useSession()
  const online = useOnline()
  const location = useLocation()
  const first = useRef(true)
  useWalletSync()

  // Move focus to the new page's heading so screen readers announce it.
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    requestAnimationFrame(() => document.getElementById('page-title')?.focus())
  }, [location.pathname])

  useEffect(() => {
    void syncServerClock()
    const onVisible = () => document.visibilityState === 'visible' && void syncServerClock(2)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [])

  const chat = { to: '/assistant', label: 'Chat', icon: ChatIcon, end: false }
  const withChat = session ? [tabs[0], chat, ...tabs.slice(1)] : tabs
  const items = session?.isAdmin
    ? [...withChat, { to: '/admin', label: 'Admin', icon: ShieldIcon, end: false }]
    : withChat

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-white px-4 py-2 font-semibold text-brand-800 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-30 bg-brand-800 text-white shadow">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <NavLink to="/" className="flex items-center gap-2 text-lg font-bold tracking-tight">
            <img src="/favicon.svg" alt="" className="size-7" />
            RailLink
          </NavLink>
          <nav aria-label="Main" className="hidden md:block">
            <ul className="flex gap-1">
              {items.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      cx('tap inline-flex items-center rounded-lg px-3 font-medium', isActive ? 'bg-white/20' : 'hover:bg-white/10')
                    }
                  >
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        {!online && (
          <div role="status" className="bg-slate-900 text-white">
            <p className="mx-auto flex max-w-3xl items-center gap-2 px-4 py-1.5 text-sm">
              <OfflineIcon className="size-4 shrink-0" />
              You are offline. Showing saved data; your paid tickets still open.
            </p>
          </div>
        )}
      </header>

      <HoldWatcher />

      <main id="main" className="mx-auto w-full max-w-3xl flex-1 px-4 pt-4 pb-28 md:pb-10">
        <Outlet />
      </main>

      <nav aria-label="Main" className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-slate-300 bg-white md:hidden">
        <ul className="mx-auto grid max-w-3xl" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
          {items.map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  cx(
                    'flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium',
                    isActive ? 'text-brand-800' : 'text-slate-600',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <span className={cx('rounded-full px-4 py-0.5', isActive && 'bg-brand-100')}>
                      <item.icon className="size-6" />
                    </span>
                    {item.label}
                  </>
                )}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>

      <Toaster />
    </div>
  )
}

function Toaster() {
  const toasts = useToasts()
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-20 z-40 flex flex-col items-center gap-2 px-4 md:bottom-6"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' ? 'alert' : 'status'}
          className={cx(
            'pointer-events-auto flex w-full max-w-md items-start gap-2 rounded-xl px-4 py-3 text-sm text-white shadow-lg',
            t.kind === 'error' ? 'bg-red-700' : t.kind === 'success' ? 'bg-green-800' : 'bg-slate-800',
          )}
        >
          <p className="flex-1">{t.message}</p>
          <button type="button" onClick={() => dismiss(t.id)} className="-m-2 rounded p-2 hover:bg-white/10">
            <XIcon className="size-4" />
            <span className="sr-only">Dismiss</span>
          </button>
        </div>
      ))}
    </div>
  )
}
