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

export function newIdempotencyKey(): string {
  // randomUUID is missing on plain-http LAN addresses, which is how a phone
  // reaches the dev server. The backend accepts at most 64 characters.
  const cryptoRef = globalThis.crypto
  if (cryptoRef && typeof cryptoRef.randomUUID === 'function') return cryptoRef.randomUUID()
  if (cryptoRef && typeof cryptoRef.getRandomValues === 'function') {
    return Array.from(cryptoRef.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`.slice(0, 64)
}
