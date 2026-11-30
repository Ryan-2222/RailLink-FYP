/** Stripe must return to the URL openAuthSessionAsync is waiting for. Expo Go uses its exp:// URL. */

/** Fields that mean this manifest was opened by the Expo Go app, not a copied app.json. */
export type ExpoGoConfigSignal = {
  debuggerHost?: string | null
  developer?: unknown
  packagerOpts?: unknown
} | null

export type CheckoutLinkFacts = {
  platform: string
  /** `expo` while the project is open inside Expo Go. Null in a standalone build. */
  appOwnership: string | null
  linkingUri: string | null
  experienceUrl: string | null
  hostUri: string | null
  /**
   * `Constants.executionEnvironment`. Expo Go is `storeClient` in expo-constants 58.
   * A dev client in these tests is not `storeClient`.
   */
  executionEnvironment: string | null
  expoGoConfig: ExpoGoConfigSignal
}

/** Turn an Expo Go experience root into the checkout route the auth session matches. */
export function experienceCheckout(uri: string | null | undefined): string | null {
  if (!uri) return null
  const bare = uri.trim().split(/[?#]/)[0]?.replace(/\/+$/, '') ?? ''
  if (!/^exps?:\/\//i.test(bare)) return null
  const marker = '/--'
  const at = bare.indexOf(marker)
  if (at === -1) return `${bare}/--/checkout`
  return `${bare.slice(0, at + marker.length)}/checkout`
}

function devHost(hostUri: string | null): { host: string; secure: boolean } | null {
  if (!hostUri) return null
  const trimmed = hostUri.trim()
  const secure = trimmed.toLowerCase().startsWith('https://')
  const host = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0]?.split('?')[0] ?? ''
  if (!host) return null
  return { host, secure }
}

function hasExpoGoConfig(config: ExpoGoConfigSignal): boolean {
  if (!config) return false
  if (typeof config.debuggerHost === 'string' && config.debuggerHost.trim()) return true
  if (config.developer != null) return true
  if (config.packagerOpts != null) return true
  return false
}

/** Expo Go is storeClient or a manifest debugger host. appOwnership is not the signal. */
export function isExpoGo(facts: CheckoutLinkFacts): boolean {
  if (facts.platform === 'web') return false
  if (facts.executionEnvironment === 'storeClient') return true
  if (facts.appOwnership === 'expo') return true
  return hasExpoGoConfig(facts.expoGoConfig)
}

/** Expo Go redirect, or null for a standalone build, a dev client, or the web. */
export function expoGoCheckoutUrl(facts: CheckoutLinkFacts): string | null {
  if (facts.platform === 'web') return null
  const fromLink = experienceCheckout(facts.linkingUri) ?? experienceCheckout(facts.experienceUrl)
  if (fromLink) return fromLink
  if (!isExpoGo(facts)) return null
  const host = devHost(facts.hostUri) ?? devHost(facts.expoGoConfig?.debuggerHost ?? null)
  if (!host) return null
  return `${host.secure ? 'exps' : 'exp'}://${host.host}/--/checkout`
}

export function checkoutRedirect(facts: CheckoutLinkFacts, createUrl: (path: string) => string): string {
  return expoGoCheckoutUrl(facts) ?? createUrl('/checkout')
}

/** Android matches the redirect prefix. An empty-host raillink return starts with raillink://checkout/{ref}. */
export function authSessionPrefix(redirect: string, bookingRef: string): string {
  const path = redirect.split(/[?#]/)[0] ?? ''
  if (
    path === 'raillink:///' ||
    path === 'raillink:///checkout' ||
    path === 'raillink:///checkout/' ||
    path === 'raillink://checkout' ||
    path === 'raillink://checkout/'
  ) {
    return `raillink://checkout/${bookingRef}`
  }
  return redirect
}
