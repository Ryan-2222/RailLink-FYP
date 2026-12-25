export class ApiError extends Error {
  readonly status: number
  /** Stable code from the API, such as `seat_taken`. Null for older string errors. */
  readonly code: string | null
  /** Seat numbers named by a `seat_taken` error. Empty otherwise. */
  readonly seats: string[]

  constructor(status: number, message: string, code: string | null = null, seats: string[] = []) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.seats = seats
  }
}

/** The client received no usable response. A timeout can occur after the server accepted a request. */
export class NetworkError extends Error {
  constructor(message = 'No connection to the server') {
    super(message)
    this.name = 'NetworkError'
  }
}

interface RequestOptions {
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

interface ClientDeps {
  baseUrl: () => string
  token: () => string | null
  onUnauthorized: () => void
  onResponse: (dateHeader: string | null, sentAt: number, receivedAt: number) => void
  fetch?: typeof fetch
}

export function isOfflineError(error: unknown): boolean {
  return error instanceof NetworkError
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError || error instanceof NetworkError) return error.message
  if (error instanceof Error) return error.message
  return 'Something went wrong'
}

/** Both direct responses and queued jobs carry the same FastAPI error detail. */
export function apiErrorFromDetail(status: number, detail: unknown, fallback: string): ApiError {
  if (typeof detail === 'string') return new ApiError(status, detail)
  if (Array.isArray(detail)) {
    const message = detail
      .map((item) => (item && typeof item === 'object' && 'msg' in item ? String(item.msg) : String(item)))
      .join('; ')
    return new ApiError(status, message)
  }
  if (detail && typeof detail === 'object') {
    const body = detail as { code?: unknown; message?: unknown; seats?: unknown }
    const message = typeof body.message === 'string' ? body.message : fallback
    const code = typeof body.code === 'string' ? body.code : null
    const seats = Array.isArray(body.seats)
      ? body.seats.filter((seat): seat is string => typeof seat === 'string')
      : []
    return new ApiError(status, message, code, seats)
  }
  return new ApiError(status, fallback)
}

function timeoutSignal(ms: number): { signal: AbortSignal; didTimeOut: () => boolean; cancel: () => void } {
  const controller = new AbortController()
  let timed = false
  const timer = setTimeout(() => {
    timed = true
    controller.abort()
  }, ms)
  return {
    signal: controller.signal,
    didTimeOut: () => timed,
    cancel: () => clearTimeout(timer),
  }
}

function combineSignals(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals)
  const controller = new AbortController()
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort()
      return controller.signal
    }
    signal.addEventListener('abort', () => controller.abort(), { once: true })
  }
  return controller.signal
}

export function createRequest(deps: ClientDeps) {
  const fetchImpl = deps.fetch ?? fetch

  async function requestTimed<T>(path: string, options: RequestOptions = {}): Promise<Timed<T>> {
    const { method = 'GET', body, auth = true, signal, headers = {}, timeoutMs = 15_000 } = options
    const finalHeaders: Record<string, string> = { Accept: 'application/json', ...headers }
    if (body !== undefined) finalHeaders['Content-Type'] = 'application/json'
    const token = auth ? deps.token() : null
    if (token) finalHeaders.Authorization = `Bearer ${token}`

    const timeout = timeoutSignal(timeoutMs)
    const combined = signal ? combineSignals([signal, timeout.signal]) : timeout.signal

    const sentAt = Date.now()
    let response: Response
    try {
      response = await fetchImpl(`${deps.baseUrl()}${path}`, {
        method,
        headers: finalHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: combined,
        cache: 'no-store',
      })
    } catch (error) {
      if (signal?.aborted && !timeout.didTimeOut()) throw error
      throw new NetworkError(
        timeout.didTimeOut() ? 'The server took too long to answer' : 'No connection to the server',
      )
    } finally {
      timeout.cancel()
    }
    const receivedAt = Date.now()
    deps.onResponse(response.headers.get('Date'), sentAt, receivedAt)

    // A late rejection from an old login must not sign out a newer session.
    if (response.status === 401 && token && token === deps.token()) deps.onUnauthorized()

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
      const detail = payload && typeof payload === 'object' && 'detail' in payload ? payload.detail : null
      throw apiErrorFromDetail(response.status, detail, `${response.status} ${response.statusText}`)
    }

    const data = (response.status === 204 ? undefined : await response.json()) as T
    return { data, sentAt, receivedAt }
  }

  async function request<T>(path: string, options?: RequestOptions): Promise<T> {
    return (await requestTimed<T>(path, options)).data
  }

  return { request, requestTimed }
}

export type RequestFn = <T>(path: string, options?: RequestOptions) => Promise<T>
export type RequestTimedFn = <T>(path: string, options?: RequestOptions) => Promise<Timed<T>>
