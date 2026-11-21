import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authSessionPrefix, checkoutRedirect, experienceCheckout, type CheckoutLinkFacts } from '../src/lib/checkoutRedirect.ts'
import { parseCheckoutReturn, returnBaseFrom } from '../../shared/src/returnLink.ts'

const lan = 'exp://192.168.3.164:8081'

function facts(overrides: Partial<CheckoutLinkFacts> = {}): CheckoutLinkFacts {
  return {
    platform: 'android',
    appOwnership: null,
    linkingUri: null,
    experienceUrl: null,
    hostUri: null,
    executionEnvironment: null,
    expoGoConfig: null,
    ...overrides,
  }
}

test('an Expo Go linking URI becomes the experience checkout path', () => {
  assert.equal(experienceCheckout(lan), `${lan}/--/checkout`)
  assert.equal(experienceCheckout(`${lan}/`), `${lan}/--/checkout`)
  assert.equal(experienceCheckout(`${lan}/--/`), `${lan}/--/checkout`)
  assert.equal(experienceCheckout(`${lan}/--/other?release-channel=default`), `${lan}/--/checkout`)
  assert.equal(experienceCheckout('exps://tunnel.exp.direct/--/home'), 'exps://tunnel.exp.direct/--/checkout')
  assert.equal(experienceCheckout('raillink://checkout'), null)
  assert.equal(experienceCheckout('http://127.0.0.1:8081'), null)
})

test('Expo Go ignores a custom-scheme createURL and keeps the auth-session prefix', () => {
  let created = ''
  const redirect = checkoutRedirect(facts({ linkingUri: lan, hostUri: '192.168.3.164:8081' }), (path) => {
    created = path
    return 'raillink://checkout'
  })
  assert.equal(created, '')
  assert.equal(redirect, `${lan}/--/checkout`)
  const base = returnBaseFrom(redirect)
  assert.equal(base, `${lan}/--`)
  const success = `${base}/checkout/RL-82152E?session_id=cs_test`
  assert.equal(success.startsWith(redirect), true)
})

test('Expo Go still uses the experience URL when the environment is mislabeled', () => {
  const redirect = checkoutRedirect(
    facts({ appOwnership: null, linkingUri: `${lan}/--/`, experienceUrl: 'raillink://' }),
    () => 'raillink://checkout',
  )
  assert.equal(redirect, `${lan}/--/checkout`)
})

test('Expo Go falls back to the dev host when only the ownership and host are known', () => {
  const redirect = checkoutRedirect(
    facts({ appOwnership: 'expo', linkingUri: 'raillink://', hostUri: 'https://192.168.3.164:8081' }),
    () => 'raillink://checkout',
  )
  assert.equal(redirect, 'exps://192.168.3.164:8081/--/checkout')
})

test('a standalone build keeps the empty-host raillink redirect', () => {
  const redirect = checkoutRedirect(
    facts({ linkingUri: 'raillink://', appOwnership: null, executionEnvironment: 'standalone', expoGoConfig: null }),
    (path) => {
      assert.equal(path, '/checkout')
      return 'raillink:///checkout'
    },
  )
  assert.equal(redirect, 'raillink:///checkout')
  const base = returnBaseFrom(redirect)
  assert.equal(base, 'raillink:///')
  const success = `${base}checkout/RL-82152E?session_id=cs_test`
  assert.equal(success.startsWith(redirect), true)
})

test('Expo Go with a raillink linking URI still uses the Metro host', () => {
  let created = ''
  const redirect = checkoutRedirect(
    facts({
      linkingUri: 'raillink:///',
      experienceUrl: 'raillink://',
      appOwnership: null,
      hostUri: '192.168.3.164:8081',
      executionEnvironment: 'storeClient',
      expoGoConfig: { debuggerHost: '192.168.3.164:8081' },
    }),
    (path) => {
      created = path
      return 'raillink:///checkout'
    },
  )
  assert.equal(created, '')
  assert.equal(redirect, 'exp://192.168.3.164:8081/--/checkout')
  assert.equal(returnBaseFrom(redirect), 'exp://192.168.3.164:8081/--')
  const success = `${returnBaseFrom(redirect)}/checkout/RL-5ADF2B?session_id=cs_test`
  assert.equal(success.startsWith(redirect), true)
})

test('storeClient alone is enough when the linking URI is the custom scheme', () => {
  const redirect = checkoutRedirect(
    facts({
      linkingUri: 'raillink://',
      experienceUrl: 'raillink:///',
      hostUri: '192.168.3.164:8081',
      executionEnvironment: 'storeClient',
    }),
    () => 'raillink:///checkout',
  )
  assert.equal(redirect, 'exp://192.168.3.164:8081/--/checkout')
})

test('an Expo Go debugger host is used when hostUri is missing', () => {
  const redirect = checkoutRedirect(
    facts({
      linkingUri: 'raillink://',
      experienceUrl: 'raillink://',
      executionEnvironment: 'bare',
      expoGoConfig: { debuggerHost: '192.168.3.164:8081', developer: { tool: 'expo-cli' } },
    }),
    () => 'raillink:///checkout',
  )
  assert.equal(redirect, 'exp://192.168.3.164:8081/--/checkout')
  assert.equal(returnBaseFrom(redirect), 'exp://192.168.3.164:8081/--')
})

test('a dev client with the app scheme is not rewritten to exp', () => {
  const redirect = checkoutRedirect(
    facts({
      linkingUri: 'raillink://',
      experienceUrl: 'raillink://',
      hostUri: '192.168.3.164:8081',
      appOwnership: null,
      executionEnvironment: 'bare',
      expoGoConfig: null,
    }),
    () => 'raillink:///checkout',
  )
  assert.equal(redirect, 'raillink:///checkout')
})

test('web keeps the page origin and does not use an exp linking URI', () => {
  const redirect = checkoutRedirect(
    facts({ platform: 'web', linkingUri: lan, experienceUrl: 'http://127.0.0.1:8081', appOwnership: 'expo' }),
    (path) => {
      assert.equal(path, '/checkout')
      return 'http://127.0.0.1:8081/checkout'
    },
  )
  assert.equal(redirect, 'http://127.0.0.1:8081/checkout')
  assert.equal(returnBaseFrom(redirect), 'http://127.0.0.1:8081')
})

test('Android accepts raillink://checkout/{ref} from an empty-host auth session', () => {
  const redirect = 'raillink:///checkout'
  const ref = 'RL-73BA55'
  const prefix = authSessionPrefix(redirect, ref)
  const success = `raillink://checkout/${ref}?session_id=cs_test_1`
  const cancel = `raillink://checkout/${ref}`
  assert.equal(prefix, `raillink://checkout/${ref}`)
  assert.equal(success.startsWith('raillink:///checkout'), false)
  assert.equal(success.startsWith(prefix), true)
  assert.equal(cancel.startsWith(prefix), true)
  assert.equal(authSessionPrefix('raillink:///', ref), prefix)
  assert.deepEqual(parseCheckoutReturn(success), { ref, sessionId: 'cs_test_1' })
  assert.equal(`raillink://checkout/RL-OTHER?session_id=cs_test_2`.startsWith(prefix), false)
})

test('Expo Go auth prefix stays the experience checkout path', () => {
  const redirect = `${lan}/--/checkout`
  const prefix = authSessionPrefix(redirect, 'RL-5ADF2B')
  assert.equal(prefix, redirect)
  const success = `${returnBaseFrom(redirect)}/checkout/RL-5ADF2B?session_id=cs_test_1`
  assert.equal(success.startsWith(prefix), true)
  assert.deepEqual(parseCheckoutReturn(success), { ref: 'RL-5ADF2B', sessionId: 'cs_test_1' })
})
