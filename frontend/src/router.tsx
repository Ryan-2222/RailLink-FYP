import { createBrowserRouter, Navigate } from 'react-router'
import { AppShell } from './components/AppShell'
import { HomePage } from './features/search/HomePage'
import { ResultsPage } from './features/search/ResultsPage'
import { LoginPage, RegisterPage } from './features/auth/AuthPages'
import { NotFoundPage } from './features/NotFoundPage'

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      { index: true, element: <HomePage /> },
      { path: 'results', element: <ResultsPage /> },
      { path: 'login', element: <LoginPage /> },
      { path: 'register', element: <RegisterPage /> },
      { path: 'home', element: <Navigate to="/" replace /> },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
])
