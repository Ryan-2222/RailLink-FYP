import { useSyncExternalStore } from 'react'
import Constants from 'expo-constants'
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
  // 10.0.2.2 is only the Android emulator's name for the computer.
  // A real phone cannot use it, or 127.0.0.1. Set EXPO_PUBLIC_API_BASE to
  // http://<LAN-IP>:8000, or save that address under Account. No /api suffix.
  if (Platform.OS === 'android' && Constants.isDevice === false) return 'http://10.0.2.2:8000'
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
