import type { CheckoutAttempt } from './checkoutAttempt'
import { rememberedSession } from './paymentRecovery'
import { plain } from './storage'

const KEY = 'raillink.checkoutSessions'

type Attempt = {
  userId: number
  sessionId: string | null
  url: string | null
  returnBase: string | null
  key: string | null
}

let attempts: Record<string, Attempt> = {}

async function persist() {
  try {
    await plain.set(KEY, JSON.stringify(attempts))
  } catch {
    // The in-memory attempt still covers this visit if storage is full.
  }
}

export const checkoutSessions = {
  async clear() {
    await plain.remove(KEY)
    attempts = {}
  },

  async hydrate() {
    try {
      const parsed = JSON.parse((await plain.get(KEY)) ?? '{}') as Record<string, Attempt>
      attempts = parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      attempts = {}
    }
  },

  /** `undefined` means this phone never started checkout for the ref. */
  lookup(ref: string): string | null | undefined {
    if (!Object.prototype.hasOwnProperty.call(attempts, ref)) return undefined
    return attempts[ref]?.sessionId ?? null
  },

  started(ref: string): boolean {
    return Object.prototype.hasOwnProperty.call(attempts, ref)
  },

  /** Saved Stripe page for this booking only. Missing fields are from older builds. */
  attempt(ref: string): CheckoutAttempt | null {
    const current = attempts[ref]
    if (!current?.url || !current.returnBase || !current.key) return null
    return {
      ref,
      returnBase: current.returnBase,
      key: current.key,
      url: current.url,
      sessionId: current.sessionId,
    }
  },

  attempts(): Record<string, CheckoutAttempt> {
    const saved: Record<string, CheckoutAttempt> = {}
    for (const [ref, current] of Object.entries(attempts)) {
      if (!current?.key) continue
      saved[ref] = {
        ref,
        returnBase: current.returnBase ?? '',
        key: current.key,
        url: current.url,
        sessionId: current.sessionId,
      }
    }
    return saved
  },

  async remember(ref: string, userId: number, sessionId: string | null) {
    const current = attempts[ref]
    attempts = {
      ...attempts,
      [ref]: {
        userId,
        sessionId: rememberedSession(current?.sessionId, sessionId),
        url: current?.url ?? null,
        returnBase: current?.returnBase ?? null,
        key: current?.key ?? null,
      },
    }
    await persist()
  },

  async saveCheckout(ref: string, userId: number, attempt: CheckoutAttempt) {
    if (attempt.ref !== ref) return
    attempts = {
      ...attempts,
      [ref]: {
        userId,
        sessionId: attempt.sessionId,
        url: attempt.url,
        returnBase: attempt.returnBase,
        key: attempt.key,
      },
    }
    await persist()
  },

  async forget(ref: string) {
    if (!Object.prototype.hasOwnProperty.call(attempts, ref)) return
    const next = { ...attempts }
    delete next[ref]
    attempts = next
    await persist()
  },

  async forgetUser(userId: number) {
    const next = Object.fromEntries(Object.entries(attempts).filter(([, attempt]) => attempt.userId !== userId))
    if (Object.keys(next).length === Object.keys(attempts).length) return
    attempts = next
    await persist()
  },
}
