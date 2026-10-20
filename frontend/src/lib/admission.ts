const KEY = 'raillink.admission'

interface StoredPass {
  token: string
  expiresAt: string | null
}

export const admission = {
  get(): string | null {
    const raw = sessionStorage.getItem(KEY)
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as StoredPass
      if (parsed.expiresAt && Date.parse(parsed.expiresAt) <= Date.now()) {
        sessionStorage.removeItem(KEY)
        return null
      }
      return parsed.token || null
    } catch {
      sessionStorage.removeItem(KEY)
      return null
    }
  },

  set(token: string, expiresAt: string | null) {
    const stored: StoredPass = { token, expiresAt }
    sessionStorage.setItem(KEY, JSON.stringify(stored))
  },

  clear() {
    sessionStorage.removeItem(KEY)
  },
}
