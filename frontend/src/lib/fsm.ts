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
 *
 * The transition table lives in shared/ so the phone app uses the same one.
 */

import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { Machine, Snapshot } from '../../../shared/src/fsm.ts'

export type { Machine, MachineConfig, Snapshot } from '../../../shared/src/fsm.ts'
export { createMachine, newIdempotencyKey } from '../../../shared/src/fsm.ts'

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
