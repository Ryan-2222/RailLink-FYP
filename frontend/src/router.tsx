import { lazy, Suspense, type ReactNode } from 'react'
import { createBrowserRouter, Navigate, useLocation } from 'react-router'
import { useSession } from './lib/auth'
import { AppShell } from './components/AppShell'
import { LoadingList } from './components/ui'
import { HomePage } from './features/search/HomePage'
import { ResultsPage } from './features/search/ResultsPage'
import { LoginPage, RegisterPage } from './features/auth/AuthPages'
import { BookPage } from './features/booking/BookPage'
import { CheckoutPage } from './features/booking/CheckoutPage'
import { TicketsPage, TicketDetailPage } from './features/tickets/TicketsPages'
import { OrdersPage } from './features/orders/OrdersPage'
import { AccountPage } from './features/account/AccountPage'
import { ChatPage } from './features/chat/ChatPage'
import { NotFoundPage } from './features/NotFoundPage'

const AdminRoutes = lazy(() => import('./features/admin/AdminRoutes'))
const SeatMapPreview = import.meta.env.DEV ? lazy(() => import('./features/booking/SeatMapPreview')) : null

function RequireAuth({ children, admin = false }: { children: ReactNode; admin?: boolean }) {
  const session = useSession()
  const location = useLocation()
  if (!session) {
    const next = encodeURIComponent(location.pathname + location.search)
    return <Navigate to={`/login?next=${next}`} replace />
  }
  if (admin && !session.isAdmin) return <Navigate to="/" replace />
  return children
}

const lazyPage = (node: ReactNode) => <Suspense fallback={<LoadingList label="Loading" />}>{node}</Suspense>

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'results', element: <ResultsPage /> },
      { path: 'login', element: <LoginPage /> },
      { path: 'register', element: <RegisterPage /> },
      {
        path: 'book/:scheduleId',
        element: (
          <RequireAuth>
            <BookPage />
          </RequireAuth>
        ),
      },
      {
        path: 'checkout/:ref',
        element: (
          <RequireAuth>
            <CheckoutPage />
          </RequireAuth>
        ),
      },
      // The wallet is reachable without a live session: it reads the device only.
      { path: 'tickets', element: <TicketsPage /> },
      { path: 'tickets/:ticketId', element: <TicketDetailPage /> },
      {
        path: 'orders',
        element: (
          <RequireAuth>
            <OrdersPage />
          </RequireAuth>
        ),
      },
      {
        path: 'assistant',
        element: (
          <RequireAuth>
            <ChatPage />
          </RequireAuth>
        ),
      },
      {
        path: 'account',
        element: (
          <RequireAuth>
            <AccountPage />
          </RequireAuth>
        ),
      },
      {
        path: 'admin/*',
        element: <RequireAuth admin>{lazyPage(<AdminRoutes />)}</RequireAuth>,
      },
      ...(SeatMapPreview ? [{ path: 'dev/seat-map', element: lazyPage(<SeatMapPreview />) }] : []),
      { path: 'home', element: <Navigate to="/" replace /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
])
