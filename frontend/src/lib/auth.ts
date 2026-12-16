import { useSyncExternalStore } from 'react'
import { activeSession, decodeSession, watchExpiry, type Session } from '../../../shared/src/session.ts'
import { admission } from './admission'

export type { Session }

const TOKEN_KEY = 'raillink.token'
localStorage.removeItem('raillink.walletOwner')

type Listener = () => void
const listeners = new Set<Listener>()

function load(): Session | null {
  const token = localStorage.getItem(TOKEN_KEY)
  if (!token) return null
  const session = decodeSession(token)
  if (!session || session.expiresAt <= Date.now()) {
    localStorage.removeItem(TOKEN_KEY)
    if (session) expiredFlag = true
    return null
  }
  return session
}

let expiredFlag = false
let current = load()
let stopExpiry = watchExpiry(current, checkSession)

function emit() {
  stopExpiry()
  stopExpiry = watchExpiry(current, checkSession)
  for (const listener of listeners) listener()
}

export const authStore = {
  get: () => activeSession(current),
  token: () => activeSession(current)?.token ?? null,

  signIn(token: string) {
    const session = decodeSession(token)
    if (!session || session.expiresAt <= Date.now()) throw new Error('Invalid or expired login. Please sign in again.')
    admission.clear()
    localStorage.setItem(TOKEN_KEY, token)
    current = session
    expiredFlag = false
    emit()
    return session
  },

  signOut() {
    admission.clear()
    localStorage.removeItem(TOKEN_KEY)
    current = null
    emit()
  },

  /** Called when the API rejects the token; the router sends the user to sign in. */
  expire() {
    if (!current) return
    expiredFlag = true
    authStore.signOut()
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

function checkSession() {
  if ((current?.token ?? null) !== localStorage.getItem(TOKEN_KEY)) {
    current = load()
    admission.clear()
    emit()
  } else if (current && !activeSession(current)) {
    authStore.expire()
  }
}

window.addEventListener('storage', (event) => {
  if (event.key === TOKEN_KEY || event.key === null) checkSession()
})
window.addEventListener('pageshow', checkSession)
window.addEventListener('focus', checkSession)
document.addEventListener('visibilitychange', checkSession)

export function useSession() {
  return useSyncExternalStore(authStore.subscribe, authStore.get)
}
