import { authStore } from '../auth'
import { serverClock } from '../serverClock'

export const API_BASE: string = import.meta.env.VITE_API_BASE ?? '/api'

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

/** The request never reached the server: offline, DNS, tunnel, timeout. */
export class NetworkError extends Error {
  constructor(message = 'No connection to the server') {
    super(message)
    this.name = 'NetworkError'
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
  body?: unknown
  auth?: boolean
  signal?: AbortSignal
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface Timed<T> {
  data: T
  sentAt: number
  receivedAt: number
}

function readDetail(payload: unknown, fallback: string): string {
  if (payload && typeof payload === 'object' && 'detail' in payload) {
    const detail = (payload as { detail: unknown }).detail
    if (typeof detail === 'string') return detail
    if (Array.isArray(detail)) {
      return detail
        .map((item) => (item && typeof item === 'object' && 'msg' in item ? String(item.msg) : String(item)))
        .join('; ')
    }
  }
  return fallback
}

export async function requestTimed<T>(path: string, options: RequestOptions = {}): Promise<Timed<T>> {
  const { method = 'GET', body, auth = true, signal, headers = {}, timeoutMs = 15_000 } = options
  const finalHeaders: Record<string, string> = { Accept: 'application/json', ...headers }
  if (body !== undefined) finalHeaders['Content-Type'] = 'application/json'
  const token = auth ? authStore.token() : null
  if (token) finalHeaders.Authorization = `Bearer ${token}`

  const timeout = AbortSignal.timeout(timeoutMs)
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout

  const sentAt = Date.now()
  let response: Response
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers: finalHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: combined,
      cache: 'no-store',
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new NetworkError(
      timeout.aborted ? 'The server took too long to answer' : 'No connection to the server',
    )
  }
  const receivedAt = Date.now()
  serverClock.sample(response.headers.get('Date'), sentAt, receivedAt)

  if (response.status === 401 && token) authStore.expire()

  if (!response.ok) {
    let payload: unknown = null
    try {
      payload = await response.json()
    } catch {
      // Non-JSON error body, e.g. a proxy page.
    }
    if (response.status >= 502 && response.status <= 504 && payload === null) {
      throw new NetworkError('The server is unreachable')
    }
    throw new ApiError(response.status, readDetail(payload, `${response.status} ${response.statusText}`))
  }

  const data = (response.status === 204 ? undefined : await response.json()) as T
  return { data, sentAt, receivedAt }
}

export async function request<T>(path: string, options?: RequestOptions): Promise<T> {
  return (await requestTimed<T>(path, options)).data
}

export function isOfflineError(error: unknown): boolean {
  return error instanceof NetworkError
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError || error instanceof NetworkError) return error.message
  if (error instanceof Error) return error.message
  return 'Something went wrong'
}
