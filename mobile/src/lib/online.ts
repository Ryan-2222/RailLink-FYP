import { useNetworkState } from 'expo-network'

/** Unknown at startup counts as online so the first screen is not blocked. */
export function useOnline() {
  const state = useNetworkState()
  return state.isConnected !== false
}
