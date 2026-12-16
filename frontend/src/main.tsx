import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from 'react-router'
import { registerSW } from 'virtual:pwa-register'
import { authStore } from './lib/auth'
import { persistOptions, queryClient } from './lib/queryClient'
import { router } from './router'
import './styles.css'

registerSW({ immediate: true })

authStore.subscribe(() => {
  queryClient.removeQueries({ queryKey: ['bookings'] })
  queryClient.removeQueries({ queryKey: ['boarding-passes'] })
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
      <RouterProvider router={router} />
    </PersistQueryClientProvider>
  </StrictMode>,
)
