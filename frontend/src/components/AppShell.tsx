import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router'
import { useSession } from '@/lib/auth'
import { useOnline } from '@/lib/hooks'
import { dismiss, useToasts } from '@/lib/toast'
import { syncServerClock } from '@/lib/api/endpoints'
import { HoldWatcher } from '@/features/booking/HoldWatcher'
import { ChatPanel } from '@/features/chat/ChatPanel'
import { ChatIcon, HomeIcon, ListIcon, OfflineIcon, ShieldIcon, TicketIcon, UserIcon, XIcon } from './icons'
import { cx, SHELL_WIDTH } from './ui'

const journeyLinks = [
  { to: '/', label: 'Search', icon: HomeIcon, end: true },
  { to: '/tickets', label: 'Tickets', icon: TicketIcon },
  { to: '/orders', label: 'Orders', icon: ListIcon },
]
const accountLink = { to: '/account', label: 'Account', icon: UserIcon, end: false }
const adminLink = { to: '/admin', label: 'Admin', icon: ShieldIcon, end: false }

const ASSISTANT_ID = 'booking-assistant'

export function AppShell() {
  const session = useSession()
  const online = useOnline()
  const location = useLocation()
  const first = useRef(true)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const mobileAssistantRef = useRef<HTMLButtonElement>(null)
  const desktopAssistantRef = useRef<HTMLButtonElement>(null)
  const assistantWasOpen = useRef(false)

  // Opening moves focus into the panel. Closing returns it to the launcher
  // that is actually on screen, including the phone header control.
  useEffect(() => {
    if (assistantOpen) {
      assistantWasOpen.current = true
      return
    }
    if (!assistantWasOpen.current) return
    assistantWasOpen.current = false
    const visible = [mobileAssistantRef.current, desktopAssistantRef.current].find(
      (button) => button !== null && button.getClientRects().length > 0,
    )
    visible?.focus()
  }, [assistantOpen])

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

  const sideLinks = session?.isAdmin ? [adminLink, accountLink] : [accountLink]
  const tabs = session?.isAdmin ? [...journeyLinks, accountLink, adminLink] : [...journeyLinks, accountLink]
  const docked = Boolean(session) && assistantOpen

  return (
    // On a wide screen the open assistant is a docked column, so the page
    // makes room for it instead of sitting underneath.
    <div className={cx('flex min-h-dvh flex-col', docked && 'xl:pr-[25rem]')}>
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-white px-4 py-2 font-semibold text-brand-800 focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white print:hidden">
        <div className={cx(SHELL_WIDTH, 'flex h-14 items-center gap-3 md:h-16 md:gap-6')}>
          <NavLink to="/" className="flex items-center gap-2 text-lg font-bold tracking-tight text-brand-900">
            <img src="/favicon.svg" alt="" className="size-7" />
            RailLink
          </NavLink>
          {session && (
            <button
              ref={mobileAssistantRef}
              type="button"
              aria-expanded={assistantOpen}
              aria-controls={ASSISTANT_ID}
              aria-label={assistantOpen ? 'Close booking assistant' : 'Booking assistant'}
              onClick={() => setAssistantOpen((value) => !value)}
              className={cx(
                'tap ml-auto inline-flex items-center gap-2 rounded-lg px-3 text-sm font-semibold ring-1 ring-inset md:hidden',
                assistantOpen ? 'bg-brand-700 text-white ring-brand-700' : 'text-brand-800 ring-slate-300 hover:bg-brand-50',
              )}
            >
              <ChatIcon className="size-5" />
              Assistant
            </button>
          )}
          <nav aria-label="Main" className="hidden min-w-0 flex-1 items-center justify-between gap-4 md:flex">
            <ul className="flex items-center gap-1">
              {journeyLinks.map((item) => (
                <li key={item.to}>
                  <TopLink {...item} />
                </li>
              ))}
            </ul>
            <ul className="flex items-center gap-1">
              {session && (
                <li>
                  <button
                    ref={desktopAssistantRef}
                    type="button"
                    aria-expanded={assistantOpen}
                    aria-controls={ASSISTANT_ID}
                    aria-label={assistantOpen ? 'Close booking assistant' : 'Booking assistant'}
                    onClick={() => setAssistantOpen((value) => !value)}
                    className={cx(
                      'tap inline-flex items-center gap-2 rounded-lg px-3 text-sm font-semibold ring-1 ring-inset',
                      assistantOpen
                        ? 'bg-brand-700 text-white ring-brand-700'
                        : 'text-brand-800 ring-slate-300 hover:bg-brand-50',
                    )}
                  >
                    <ChatIcon className="size-5" />
                    Assistant
                  </button>
                </li>
              )}
              {sideLinks.map((item) => (
                <li key={item.to}>
                  <TopLink {...item} />
                </li>
              ))}
            </ul>
          </nav>
        </div>
        {!online && (
          <div role="status" className="bg-slate-900 text-white">
            <p className={cx(SHELL_WIDTH, 'flex items-center gap-2 py-1.5 text-sm')}>
              <OfflineIcon className="size-4 shrink-0" />
              You are offline. Reconnect to view your tickets and orders.
            </p>
          </div>
        )}
      </header>

      <HoldWatcher />

      <main id="main" className={cx(SHELL_WIDTH, 'min-w-0 flex-1 pt-5 pb-28 md:pt-6 md:pb-12 print:p-0')}>
        {/* Discard local form state when another tab changes accounts. */}
        <Outlet key={session?.userId ?? 'guest'} />
      </main>

      <nav
        aria-label="Main"
        className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-slate-300 bg-white md:hidden print:hidden"
      >
        <ul className="mx-auto grid max-w-3xl" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
          {tabs.map((item) => (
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
      {session && <ChatPanel key={session.userId} id={ASSISTANT_ID} open={assistantOpen} onOpenChange={setAssistantOpen} />}
    </div>
  )
}

function TopLink({ to, label, icon: Icon, end }: (typeof journeyLinks)[number]) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cx(
          'tap inline-flex items-center gap-2 rounded-lg px-3 text-sm font-semibold',
          isActive ? 'bg-brand-50 text-brand-900' : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900',
        )
      }
    >
      <Icon className="size-5" />
      {label}
    </NavLink>
  )
}

function Toaster() {
  const toasts = useToasts()
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex flex-col items-center gap-2 px-4 md:bottom-6 print:hidden"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' ? 'alert' : 'status'}
          className={cx(
            'pointer-events-auto flex w-full max-w-md items-start gap-2 rounded-lg px-4 py-3 text-sm text-white shadow-lg',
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
