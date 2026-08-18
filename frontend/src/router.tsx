import { type ReactNode } from 'react'
import { createBrowserRouter, Navigate, useLocation } from 'react-router'
import { useSession } from './lib/auth'
import { AppShell } from './components/AppShell'
import { HomePage } from './features/search/HomePage'
import { ResultsPage } from './features/search/ResultsPage'
import { LoginPage, RegisterPage } from './features/auth/AuthPages'
import { BookPage } from './features/booking/BookPage'
import { CheckoutPage } from './features/booking/CheckoutPage'
import { TicketsPage, TicketDetailPage } from './features/tickets/TicketsPages'
import { OrdersPage } from './features/orders/OrdersPage'
import { AccountPage } from './features/account/AccountPage'
import { NotFoundPage } from './features/NotFoundPage'

function RequireAuth({ children }: { children: ReactNode }) {
  const session = useSession()
  const location = useLocation()
  if (!session) {
    const next = encodeURIComponent(location.pathname + location.search)
    return <Navigate to={`/login?next=${next}`} replace />
  }
  return children
}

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
        path: 'account',
        element: (
          <RequireAuth>
            <AccountPage />
          </RequireAuth>
        ),
      },
      { path: 'home', element: <Navigate to="/" replace /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
])
