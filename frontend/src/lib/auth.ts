import { useSyncExternalStore } from 'react'

const TOKEN_KEY = 'raillink.token'
// Survives token expiry so saved tickets still open offline; cleared only by
// an explicit sign-out.
const OWNER_KEY = 'raillink.walletOwner'

export interface Session {
  token: string
  userId: number
  email: string
  isAdmin: boolean
  expiresAt: number
}

type Listener = () => void
const listeners = new Set<Listener>()

function decode(token: string): Session | null {
  try {
    const part = token.split('.')[1]
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'))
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

function load(): Session | null {
  const token = localStorage.getItem(TOKEN_KEY)
  if (!token) return null
  const session = decode(token)
  if (!session || session.expiresAt < Date.now()) {
    localStorage.removeItem(TOKEN_KEY)
    if (session) expiredFlag = true
    return null
  }
  return session
}

let expiredFlag = false
let current = load()

function emit() {
  for (const listener of listeners) listener()
}

export const authStore = {
  get: () => current,
  token: () => current?.token ?? null,

  signIn(token: string) {
    const session = decode(token)
    if (!session) throw new Error('The server sent a token this app cannot read')
    localStorage.setItem(TOKEN_KEY, token)
    localStorage.setItem(OWNER_KEY, JSON.stringify({ userId: session.userId, email: session.email }))
    current = session
    expiredFlag = false
    emit()
    return session
  },

  signOut() {
    localStorage.removeItem(TOKEN_KEY)
    localStorage.removeItem(OWNER_KEY)
    current = null
    emit()
  },

  /** Called when the API rejects the token; the router sends the user to sign in. */
  expire() {
    if (!current) return
    expiredFlag = true
    localStorage.removeItem(TOKEN_KEY)
    current = null
    emit()
  },

  walletOwner(): { userId: number; email: string } | null {
    if (current) return { userId: current.userId, email: current.email }
    try {
      return JSON.parse(localStorage.getItem(OWNER_KEY) ?? 'null')
    } catch {
      return null
    }
  },

  consumeExpired() {
    const was = expiredFlag
    expiredFlag = false
    return was
  },

  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

window.addEventListener('storage', (event) => {
  if (event.key === TOKEN_KEY) {
    current = load()
    emit()
  }
})

export function useSession() {
  return useSyncExternalStore(authStore.subscribe, authStore.get)
}
