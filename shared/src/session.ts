export interface Session {
  token: string
  userId: number
  email: string
  isAdmin: boolean
  expiresAt: number
}

function decodeBase64Url(value: string): string {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  if (typeof globalThis.atob === 'function') return globalThis.atob(padded)
  return ''
}

/** Reads the claims the API puts in the JWT. The signature is checked by the server. */
export function decodeSession(token: string): Session | null {
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const json = decodeBase64Url(part)
    const claims = JSON.parse(json) as { sub: string; email: string; is_admin: boolean; exp: number }
    const userId = Number(claims.sub)
    if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(claims.exp)) return null
    return {
      token,
      userId,
      email: claims.email,
      isAdmin: Boolean(claims.is_admin),
      expiresAt: claims.exp * 1000,
    }
  } catch {
    return null
  }
}

/** Check on every read too, since background timers can be suspended. */
export function activeSession(session: Session | null) {
  return session && session.expiresAt > Date.now() ? session : null
}

/** A session can expire while the user leaves a ticket open without making any requests. */
export function watchExpiry(session: Session | null, expire: () => void) {
  if (!session) return () => {}
  const delay = () => Math.min(session.expiresAt - Date.now(), 2_147_483_647)
  const check = () => {
    if (activeSession(session)) timer = setTimeout(check, delay())
    else expire()
  }
  let timer = setTimeout(check, delay())
  return () => clearTimeout(timer)
}
