import { useSyncExternalStore } from 'react'

export interface Toast {
  id: number
  kind: 'info' | 'success' | 'error'
  message: string
}

type Listener = () => void
const listeners = new Set<Listener>()
let toasts: Toast[] = []
let nextId = 1

function emit() {
  for (const listener of listeners) listener()
}

function push(kind: Toast['kind'], message: string, ms = 5000) {
  const id = nextId++
  toasts = [...toasts.slice(-2), { id, kind, message }]
  emit()
  setTimeout(() => dismiss(id), ms)
}

export function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id)
  emit()
}

export const toast = {
  info: (message: string) => push('info', message),
  success: (message: string) => push('success', message),
  error: (message: string) => push('error', message, 8000),
}

export function useToasts() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => toasts,
  )
}
