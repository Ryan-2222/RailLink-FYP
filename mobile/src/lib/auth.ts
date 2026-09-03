import { useSyncExternalStore } from 'react'
import { decodeSession, type Session } from '../../../shared/src/session'
import { deleteSecret, getSecret, plain, setSecret } from './storage'

export type { Session }

const TOKEN_KEY = 'raillink.token'
const OWNER_KEY = 'raillink.walletOwner'

type Owner = { userId: number; email: string }
type Listener = () => void

const listeners = new Set<Listener>()

let session: Session | null = null
let owner: Owner | null = null
let expiredFlag = false

function emit() {
  for (const listener of listeners) listener()
}

function parseOwner(raw: string | null): Owner | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Owner
    if (!parsed || typeof parsed.userId !== 'number' || typeof parsed.email !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

export const authStore = {
  get: () => session,
  token: () => session?.token ?? null,
  // Stable object. A fresh object here makes useSyncExternalStore render forever.
  owner: () => owner,

  async hydrate() {
    const [token, ownerRaw] = await Promise.all([getSecret(TOKEN_KEY), plain.get(OWNER_KEY)])
    owner = parseOwner(ownerRaw)
    if (token) {
      const decoded = decodeSession(token)
      if (decoded && decoded.expiresAt >= Date.now()) {
        session = decoded
        owner = { userId: decoded.userId, email: decoded.email }
      } else {
        await deleteSecret(TOKEN_KEY)
        if (decoded) expiredFlag = true
        session = null
      }
    }
    emit()
  },

  async signIn(token: string) {
    const decoded = decodeSession(token)
    if (!decoded) throw new Error('The server sent a token this app cannot read')
    session = decoded
    owner = { userId: decoded.userId, email: decoded.email }
    expiredFlag = false
    await setSecret(TOKEN_KEY, token)
    await plain.set(OWNER_KEY, JSON.stringify(owner))
    emit()
    return decoded
  },

  async signOut() {
    session = null
    owner = null
    await deleteSecret(TOKEN_KEY)
    await plain.remove(OWNER_KEY)
    emit()
  },

  expire() {
    if (!session) return
    expiredFlag = true
    session = null
    void deleteSecret(TOKEN_KEY)
    emit()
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

export function useOwner() {
  return useSyncExternalStore(authStore.subscribe, authStore.owner)
}
