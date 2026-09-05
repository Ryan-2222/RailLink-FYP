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
    return {
      token,
      userId: Number(claims.sub),
      email: claims.email,
      isAdmin: Boolean(claims.is_admin),
      expiresAt: claims.exp * 1000,
    }
  } catch {
    return null
  }
}
