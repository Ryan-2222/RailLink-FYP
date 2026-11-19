import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkoutRedirect, experienceCheckout, type CheckoutLinkFacts } from '../src/lib/checkoutRedirect.ts'
import { returnBaseFrom } from '../../shared/src/returnLink.ts'

const lan = 'exp://192.168.3.164:8081'

function facts(overrides: Partial<CheckoutLinkFacts> = {}): CheckoutLinkFacts {
  return {
    platform: 'android',
    appOwnership: null,
    linkingUri: null,
    experienceUrl: null,
    hostUri: null,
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
  const redirect = checkoutRedirect(facts({ linkingUri: 'raillink://', appOwnership: null }), (path) => {
    assert.equal(path, '/checkout')
    return 'raillink:///checkout'
  })
  assert.equal(redirect, 'raillink:///checkout')
  const base = returnBaseFrom(redirect)
  assert.equal(base, 'raillink:///')
  const success = `${base}checkout/RL-82152E?session_id=cs_test`
  assert.equal(success.startsWith(redirect), true)
})

test('a dev client with the app scheme is not rewritten to exp', () => {
  const redirect = checkoutRedirect(
    facts({ linkingUri: 'raillink://', experienceUrl: 'raillink://', hostUri: '192.168.3.164:8081' }),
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
