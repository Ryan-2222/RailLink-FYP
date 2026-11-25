export interface StoredPass {
  token: string
  expiresAt: string | null
}

/** Drop a pass that is missing or already expired. The web does the same check. */
export function readStoredPass(raw: string | null, now = Date.now()): StoredPass | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as StoredPass
    if (!parsed || typeof parsed.token !== 'string' || !parsed.token) return null
    if (parsed.expiresAt && Date.parse(parsed.expiresAt) <= now) return null
    return { token: parsed.token, expiresAt: parsed.expiresAt ?? null }
  } catch {
    return null
  }
}
