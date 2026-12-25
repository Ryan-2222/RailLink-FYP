import { authStore } from '../auth'
import { serverClock } from '../serverClock'
import {
  ApiError,
  createRequest,
  errorMessage,
  isOfflineError,
} from '../../../../shared/src/apiClient.ts'

export { ApiError, errorMessage, isOfflineError }

const API_BASE: string = import.meta.env.VITE_API_BASE ?? '/api'

const transport = createRequest({
  baseUrl: () => API_BASE,
  token: () => authStore.token(),
  onUnauthorized: () => authStore.expire(),
  onResponse: (dateHeader, sentAt, receivedAt) => serverClock.sample(dateHeader, sentAt, receivedAt),
})

export const requestTimed = transport.requestTimed
export const request = transport.request
