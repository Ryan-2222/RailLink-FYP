import { createRequest } from '../../../shared/src/apiClient'
import { bookingHeaders, chatBody, createApi } from '../../../shared/src/endpoints'
import { syncServerClock as syncClock } from '../../../shared/src/clockSync'
import { serverClock } from '../../../shared/src/serverClock'
import type { ChatReply, ChatTurn } from '../../../shared/src/types'
import { admission } from './admission'
import { apiBaseStore } from './apiBase'
import { authStore } from './auth'
import { parseJourneyOffers } from './journeys'
import { parseFavourites, parsePassengers, type SavedPassenger } from './userData'

const transport = createRequest({
  baseUrl: () => apiBaseStore.current(),
  token: () => authStore.token(),
  onUnauthorized: () => authStore.expire(),
  onResponse: (dateHeader, sentAt, receivedAt) => serverClock.sample(dateHeader, sentAt, receivedAt),
})

const core = createApi(transport.request, transport.requestTimed, admission.get)

export type { WaitingRoomStatus } from '../../../shared/src/types'

export const api = {
  ...core,
  /** Passenger assistant. The server holds the model key and refuses admin tools. */
  chat: (messages: ChatTurn[]) =>
    transport.request<ChatReply>('/chat', {
      method: 'POST',
      headers: bookingHeaders(admission.get()),
      body: chatBody(messages),
      timeoutMs: 120_000,
    }),
  confirmChat: (actionId: string) =>
    transport.request<ChatReply>('/chat/confirm', {
      method: 'POST',
      headers: bookingHeaders(admission.get()),
      body: { action_id: actionId },
      timeoutMs: 120_000,
    }),
  /** Direct trains and one-change journeys. A party size drops runs that are too small but not sold out. */
  searchJourneys: async (
    origin: string,
    destination: string,
    date: string,
    passengers?: number,
    signal?: AbortSignal,
  ) => parseJourneyOffers(await core.search(origin, destination, date, passengers, signal)),
  passengers: async () => parsePassengers(await transport.request<unknown>('/me/passengers')),
  addPassenger: (name: string) =>
    transport.request<SavedPassenger>('/me/passengers', { method: 'POST', body: { name } }),
  removePassenger: (id: number) => transport.request<void>(`/me/passengers/${id}`, { method: 'DELETE' }),
  favourites: async () => parseFavourites(await transport.request<unknown>('/me/favourites')),
  setFavourite: async (train: { trainCode: string; origin: string; destination: string }, on: boolean) => {
    const body = { train_code: train.trainCode, origin: train.origin, destination: train.destination }
    const method = on ? 'PUT' : 'DELETE'
    await transport.request('/me/favourites', { method, body })
    return parseFavourites(await transport.request<unknown>('/me/favourites'))
  },
}

export function syncServerClock(samples = 2) {
  return syncClock(transport.requestTimed, samples)
}

export { ApiError, errorMessage, isOfflineError } from '../../../shared/src/apiClient'
