import { useSyncExternalStore } from 'react'
import { readStoredPass } from './admissionToken'
import { plain } from './storage'

/**
 * The waiting-room pass. The web keeps it in sessionStorage. The phone keeps
 * the same token in memory, and writes it so a reload during the pass still
 * counts as admitted.
 */

const KEY = 'raillink.admission'

type Listener = () => void

let token: string | null = null
let expiresAt: string | null = null
let hydrated = false
const listeners = new Set<Listener>()

function emit() {
  for (const listener of listeners) listener()
}

export const admission = {
  get(): string | null {
    if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
      token = null
      expiresAt = null
      void plain.remove(KEY)
      return null
    }
    return token
  },

  set(next: string, nextExpires: string | null) {
    token = next
    expiresAt = nextExpires
    void plain.set(KEY, JSON.stringify({ token: next, expiresAt: nextExpires }))
    emit()
  },

  clear() {
    token = null
    expiresAt = null
    void plain.remove(KEY)
    emit()
  },

  async hydrate() {
    try {
      const stored = readStoredPass(await plain.get(KEY))
      token = stored?.token ?? null
      expiresAt = stored?.expiresAt ?? null
      if (!stored) void plain.remove(KEY)
    } catch {
      token = null
      expiresAt = null
    }
    hydrated = true
    emit()
  },
}

function subscribe(listener: Listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useAdmission(): string | null {
  return useSyncExternalStore(subscribe, admission.get, admission.get)
}

export function useAdmissionReady(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => hydrated,
    () => hydrated,
  )
}
