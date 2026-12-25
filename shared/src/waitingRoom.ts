import { errorMessage } from './apiClient'
import type { WaitingRoomStatus } from './types'

interface WaitingRoomApi {
  joinWaitingRoom(): Promise<WaitingRoomStatus>
  waitingRoom(): Promise<WaitingRoomStatus>
}

interface AdmissionStore {
  set(token: string, expiresAt: string | null): void
  clear(): void
}

export function waitingText(status: WaitingRoomStatus) {
  const place = status.position
  if (place == null) return 'Waiting for a place in the queue.'
  if (place === 1) return 'You are number 1 in the queue. You are next.'
  return `You are number ${place} in the queue. ${status.ahead ?? place - 1} people are ahead of you.`
}

/** Join once and wait one second after each reply. Ignore responses after the view closes. */
export function watchWaitingRoom(
  api: WaitingRoomApi,
  admission: AdmissionStore,
  receive: (status: WaitingRoomStatus) => void,
  fail: (message: string, joining: boolean) => void,
) {
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  async function poll(joining: boolean) {
    try {
      const result = await (joining ? api.joinWaitingRoom() : api.waitingRoom())
      if (closed) return

      if (result.bypass) {
        admission.clear()
      } else if (result.admitted && result.token) {
        admission.set(result.token, result.expires_at)
      }
      receive(result)
      if (result.admitted) return
    } catch (error) {
      if (closed) return
      fail(errorMessage(error), joining)
      // The passenger retries a failed join. A failed status check keeps their place.
      if (joining) return
    }
    timer = setTimeout(() => void poll(false), 1000)
  }

  void poll(true)
  return () => {
    closed = true
    clearTimeout(timer)
  }
}
