import Constants from 'expo-constants'
import * as Linking from 'expo-linking'
import { Platform } from 'react-native'
import { checkoutRedirect } from './checkoutRedirect'

/** One redirect string for openAuthSessionAsync and for return_base. */
export function currentCheckoutRedirect(): string {
  return checkoutRedirect(
    {
      platform: Platform.OS,
      appOwnership: Constants.appOwnership ?? null,
      linkingUri: Constants.linkingUri ?? null,
      experienceUrl: Constants.experienceUrl ?? null,
      hostUri: Constants.expoConfig?.hostUri ?? null,
    },
    (path) => Linking.createURL(path),
  )
}
