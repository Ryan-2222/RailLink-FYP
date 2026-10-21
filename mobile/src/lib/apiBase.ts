import { useSyncExternalStore } from 'react'
import { Platform } from 'react-native'
import { normalizeApiBase } from '../../../shared/src/returnLink'
import { plain } from './storage'

const KEY = 'raillink.apiBase'
type Listener = () => void
const listeners = new Set<Listener>()

let override: string | null = null

function emit() {
  for (const listener of listeners) listener()
}

export function defaultApiBase(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_BASE?.trim()
  if (fromEnv) return fromEnv.replace(/\/+$/, '')
  // Android emulator reaches the host machine as 10.0.2.2. A real phone needs the LAN address.
  if (Platform.OS === 'android') return 'http://10.0.2.2:8000'
  return 'http://127.0.0.1:8000'
}

export const apiBaseStore = {
  current: () => override ?? defaultApiBase(),
  saved: () => override,

  async hydrate() {
    override = await plain.get(KEY)
    emit()
  },

  async set(value: string) {
    const next = normalizeApiBase(value)
    override = next
    await plain.set(KEY, next)
    emit()
  },

  async clear() {
    override = null
    await plain.remove(KEY)
    emit()
  },

  subscribe(listener: Listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
}

export function useApiBase() {
  return useSyncExternalStore(apiBaseStore.subscribe, apiBaseStore.current)
}
