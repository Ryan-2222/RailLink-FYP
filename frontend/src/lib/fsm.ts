/**
 * Events the current state does not list are ignored, so a second PAY while
 * `paying` does not start another request. Entry effects run outside render,
 * so StrictMode cannot repeat them. The phone uses the same tables in shared/.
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
