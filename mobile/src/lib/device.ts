import { apiBaseStore } from './apiBase'
import { authStore } from './auth'
import { checkoutSessions } from './checkoutSessions'
import { holdStore } from './holds'
import { walletStore } from './wallet'

let ready = false
type Listener = () => void
const listeners = new Set<Listener>()

function emit() {
  for (const listener of listeners) listener()
}

export async function hydrateDevice() {
  await Promise.all([
    authStore.hydrate(),
    apiBaseStore.hydrate(),
    holdStore.hydrate(),
    walletStore.hydrate(),
    checkoutSessions.hydrate(),
  ])
  ready = true
  emit()
}

export const deviceStore = {
  ready: () => ready,
  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}
