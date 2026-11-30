/**
 * The phone only talks to POST /chat. The server owns the model key and the
 * tool list. Those tools search, hold, and cancel for the signed-in passenger.
 * They do not scan tickets or change the account email.
 */

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface ChatCard {
  action_id: string
  kind: 'hold' | 'checkout' | 'cancel'
  title: string
  lines: string[]
  confirm_label: string
  cancel_label: string
}

export interface ChatHold {
  booking_ref: string
  hold_expires_at: string | null
  schedule_id: number
  train_code: string
  service_date: string
  board_station_id: number
  alight_station_id: number
  origin: string
  destination: string
  depart_at: string | null
  arrive_at: string | null
}

export interface ChatReply {
  reply: string
  card: ChatCard | null
  checkout_url: string | null
  booking_ref: string | null
  hold: ChatHold | null
}

/** Confirming payment leaves the chat for this app's checkout screen. */
export function chatCheckoutPath(reply: { checkout_url?: string | null; booking_ref?: string | null }): string | null {
  const url = reply.checkout_url?.trim() ?? ''
  const onSite = url.match(/^\/checkout\/(RL-[0-9A-F]+)\/?$/)
  if (onSite) return `/checkout/${onSite[1]}`
  const ref = reply.booking_ref?.trim() ?? ''
  if (url && /^RL-[0-9A-F]+$/.test(ref)) return `/checkout/${ref}`
  return null
}
