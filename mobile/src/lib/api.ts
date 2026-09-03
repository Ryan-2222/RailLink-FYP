import { createApi } from '../../../shared/src/endpoints'
import { createRequest } from '../../../shared/src/apiClient'
import { syncServerClock as syncClock } from '../../../shared/src/clockSync'
import { serverClock } from '../../../shared/src/serverClock'
import { apiBaseStore } from './apiBase'
import { authStore } from './auth'

const transport = createRequest({
  baseUrl: () => apiBaseStore.current(),
  token: () => authStore.token(),
  onUnauthorized: () => authStore.expire(),
  onResponse: (dateHeader, sentAt, receivedAt) => serverClock.sample(dateHeader, sentAt, receivedAt),
})

export const api = createApi(transport.request, transport.requestTimed)

export function syncServerClock(samples = 2) {
  return syncClock(transport.requestTimed, samples)
}

export { ApiError, NetworkError, errorMessage, isOfflineError } from '../../../shared/src/apiClient'
