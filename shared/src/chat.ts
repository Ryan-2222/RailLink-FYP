import { ApiError, errorMessage } from './apiClient'
import { parseServerInstant, type Hold } from './holds'
import type { ChatCard, ChatHold, ChatReply, ChatTurn } from './types'

interface ChatClient {
  chat(messages: ChatTurn[]): Promise<ChatReply>
  confirmChat(id: string): Promise<ChatReply>
  declineChat(id: string): Promise<ChatReply>
}

interface Conversation {
  messages: ChatTurn[]
  card: ChatCard | null
  draft: string
  busy: boolean
  error: string | null
}

export const emptyChat: Conversation = { messages: [], card: null, draft: '', busy: false, error: null }
export type ChatAction = 'send' | 'confirm' | 'decline'

/** Only a confirmation can authorise a pending action. A failed send restores the draft. */
export async function submitChat(
  api: ChatClient,
  action: ChatAction,
  current: Conversation,
  update: (next: Conversation) => void,
  onReply: (reply: ChatReply) => Promise<void>,
) {
  if (current.busy) return
  const text = current.draft.trim()
  const { card, messages } = current
  const pending = { ...current, busy: true, error: null }
  let reply: ChatReply
  try {
    if (action === 'send') {
      if (!text) return
      pending.messages = [...messages, { role: 'user', content: text }]
      pending.draft = ''
      update(pending)
      reply = await api.chat(pending.messages)
    } else {
      if (!card) return
      update(pending)
      reply = action === 'confirm'
        ? await api.confirmChat(card.action_id)
        : await api.declineChat(card.action_id)
    }
  } catch (error) {
    // Discard an expired or already handled card. Keep it available after a connection error.
    const expired =
      action !== 'send' && error instanceof ApiError && (error.status === 404 || error.status === 409)
    update({ ...current, card: expired ? null : card, error: errorMessage(error) })
    return
  }

  const result: Conversation = {
    ...pending,
    messages: [...pending.messages, { role: 'assistant', content: reply.reply }],
    card: reply.card,
    busy: false,
  }
  // A local refresh failure must not offer to submit an already confirmed action again.
  try {
    await onReply(reply)
    update(result)
  } catch (error) {
    update({ ...result, error: errorMessage(error) })
  }
}

export function chatHold(userId: number, hold: ChatHold | null): Hold | null {
  if (!hold?.hold_expires_at) return null
  const expiresAt = parseServerInstant(hold.hold_expires_at)
  if (Number.isNaN(expiresAt)) return null
  return {
    ref: hold.booking_ref,
    userId,
    expiresAt,
    state: 'active',
    journey: {
      scheduleId: hold.schedule_id,
      trainCode: hold.train_code,
      serviceDate: hold.service_date.slice(0, 10),
      boardStationId: hold.board_station_id,
      alightStationId: hold.alight_station_id,
      origin: hold.origin,
      destination: hold.destination,
      departAt: hold.depart_at,
      arriveAt: hold.arrive_at,
    },
  }
}
