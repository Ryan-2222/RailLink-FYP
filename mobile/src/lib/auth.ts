import { useSyncExternalStore } from 'react'
import { activeSession, decodeSession, watchExpiry, type Session } from '../../../shared/src/session'
import { queryClient } from './queryClient'
import { deleteSecret, getSecret, plain, setSecret } from './storage'

export type { Session }

const TOKEN_KEY = 'raillink.token'
type Listener = () => void

const listeners = new Set<Listener>()

let session: Session | null = null
let expiredFlag = false
let stopExpiry = () => {}

function setSession(next: Session | null) {
  stopExpiry()
  session = next
  stopExpiry = watchExpiry(next, () => authStore.expire())
  queryClient.removeQueries({ queryKey: ['bookings'] })
  queryClient.removeQueries({ queryKey: ['boarding-passes'] })
  for (const listener of listeners) listener()
}

export const authStore = {
  get: () => activeSession(session),
  token: () => activeSession(session)?.token ?? null,

  async hydrate() {
    // Also purge installations where the login had already expired before upgrade.
    const [token] = await Promise.all([
      getSecret(TOKEN_KEY),
      plain.remove('raillink.wallet'),
      plain.remove('raillink.walletOwner'),
    ])
    const decoded = token ? decodeSession(token) : null
    if (token && (!decoded || decoded.expiresAt <= Date.now())) {
      expiredFlag = Boolean(decoded)
      await deleteSecret(TOKEN_KEY)
      setSession(null)
      return
    }
    setSession(decoded)
  },

  async signIn(token: string) {
    const decoded = decodeSession(token)
    if (!decoded || decoded.expiresAt <= Date.now()) throw new Error('Invalid or expired login. Please sign in again.')
    await setSecret(TOKEN_KEY, token)
    expiredFlag = false
    setSession(decoded)
    return decoded
  },

  signOut() {
    setSession(null)
    return deleteSecret(TOKEN_KEY)
  },

  checkExpiry() {
    if (session && !activeSession(session)) authStore.expire()
  },

  expire() {
    if (!session) return
    expiredFlag = true
    void authStore.signOut()
  },

  consumeExpired() {
    const was = expiredFlag
    expiredFlag = false
    return was
  },

  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

export function useSession() {
  return useSyncExternalStore(authStore.subscribe, authStore.get)
}
