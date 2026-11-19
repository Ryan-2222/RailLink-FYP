import Constants from 'expo-constants'
import * as Linking from 'expo-linking'
import { Platform } from 'react-native'
import { checkoutRedirect, type ExpoGoConfigSignal } from './checkoutRedirect'

/**
 * `Constants.expoGoConfig` is the Expo Go manifest. An embedded app config is
 * sometimes returned whole, so only debugger/packager fields count.
 */
function readExpoGoConfig(): ExpoGoConfigSignal {
  const raw = Constants.expoGoConfig
  if (!raw || typeof raw !== 'object') return null
  const record = raw as { debuggerHost?: unknown; developer?: unknown; packagerOpts?: unknown }
  const debuggerHost = typeof record.debuggerHost === 'string' ? record.debuggerHost : null
  if (!debuggerHost && record.developer == null && record.packagerOpts == null) return null
  return { debuggerHost, developer: record.developer, packagerOpts: record.packagerOpts }
}

/** One redirect string for openAuthSessionAsync and for return_base. */
export function currentCheckoutRedirect(): string {
  return checkoutRedirect(
    {
      platform: Platform.OS,
      appOwnership: Constants.appOwnership ?? null,
      linkingUri: Constants.linkingUri ?? null,
      experienceUrl: Constants.experienceUrl ?? null,
      hostUri: Constants.expoConfig?.hostUri ?? null,
      executionEnvironment: Constants.executionEnvironment ?? null,
      expoGoConfig: readExpoGoConfig(),
    },
    (path) => Linking.createURL(path),
  )
}
