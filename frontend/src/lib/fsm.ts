/**
 * A small finite state machine with one-way data flow:
 *
 *   UI  --send(event)-->  transition(state, event)  -->  new state  -->  UI
 *                                                     \-> entry effect --send(result)-->
 *
 * An event that the current state does not list is ignored. That is what
 * stops a double tap: while the machine is in `paying`, a second PAY has no
 * transition, so no second request is made. Side effects run only when a
 * state is entered, outside React's render, so StrictMode cannot repeat them.
 */

import { useCallback, useLayoutEffect, useRef, useState } from 'react'

export interface Snapshot<S extends string, C> {
  value: S
  context: C
}

type EventOf<E extends { type: string }, T extends E['type']> = Extract<E, { type: T }>

type Handlers<S extends string, C, E extends { type: string }> = {
  [T in E['type']]?: (context: C, event: EventOf<E, T>) => Snapshot<S, C> | null
}

export type MachineConfig<S extends string, C, E extends { type: string }> = {
  [K in S]: Handlers<S, C, E>
}

export interface Machine<S extends string, C, E extends { type: string }> {
  config: MachineConfig<S, C, E>
  transition(snapshot: Snapshot<S, C>, event: E): Snapshot<S, C>
}

export function createMachine<S extends string, C, E extends { type: string }>(
  config: MachineConfig<S, C, E>,
): Machine<S, C, E> {
  return {
    config,
    transition(snapshot, event) {
      const handler = config[snapshot.value][event.type as E['type']] as
        | ((context: C, event: E) => Snapshot<S, C> | null)
        | undefined
      if (!handler) return snapshot
      return handler(snapshot.context, event) ?? snapshot
    },
  }
}

export type Effects<S extends string, C, E extends { type: string }> = Partial<
  Record<S, (context: C, send: (event: E) => boolean) => void>
>

export function useMachine<S extends string, C, E extends { type: string }>(
  machine: Machine<S, C, E>,
  initial: Snapshot<S, C> | (() => Snapshot<S, C>),
  effects: Effects<S, C, E> = {},
) {
  const [snapshot, setSnapshot] = useState(initial)
  const current = useRef(snapshot)
  const effectsRef = useRef(effects)
  const mounted = useRef(true)

  useLayoutEffect(() => {
    effectsRef.current = effects
  })

  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const send = useCallback(
    (event: E): boolean => {
      if (!mounted.current) return false
      const previous = current.current
      const next = machine.transition(previous, event)
      if (next === previous) return false
      current.current = next
      setSnapshot(next)
      if (next.value !== previous.value) effectsRef.current[next.value]?.(next.context, send)
      return true
    },
    [machine],
  )

  return [snapshot, send] as const
}

export function newIdempotencyKey() {
  // randomUUID is missing on plain-http LAN addresses, which is how a phone
  // reaches the dev server.
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
}
