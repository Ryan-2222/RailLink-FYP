import { rememberedSession } from './paymentRecovery'
import { plain } from './storage'

const KEY = 'raillink.checkoutSessions'

type Attempt = { userId: number; sessionId: string | null }

let attempts: Record<string, Attempt> = {}

async function persist() {
  try {
    await plain.set(KEY, JSON.stringify(attempts))
  } catch {
    // The in-memory attempt still covers this visit if storage is full.
  }
}

export const checkoutSessions = {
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

  async remember(ref: string, userId: number, sessionId: string | null) {
    const current = Object.prototype.hasOwnProperty.call(attempts, ref) ? attempts[ref]?.sessionId : undefined
    attempts = { ...attempts, [ref]: { userId, sessionId: rememberedSession(current, sessionId) } }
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
