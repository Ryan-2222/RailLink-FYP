import { authStore } from '../auth'
import { serverClock } from '../serverClock'
import {
  ApiError,
  NetworkError,
  createRequest,
  errorMessage,
  isOfflineError,
  type RequestOptions,
  type Timed,
} from '../../../../shared/src/apiClient.ts'

export { ApiError, NetworkError, errorMessage, isOfflineError }
export type { RequestOptions, Timed }

export const API_BASE: string = import.meta.env.VITE_API_BASE ?? '/api'

const transport = createRequest({
  baseUrl: () => API_BASE,
  token: () => authStore.token(),
  onUnauthorized: () => authStore.expire(),
  onResponse: (dateHeader, sentAt, receivedAt) => serverClock.sample(dateHeader, sentAt, receivedAt),
})

export const requestTimed = transport.requestTimed
export const request = transport.request
