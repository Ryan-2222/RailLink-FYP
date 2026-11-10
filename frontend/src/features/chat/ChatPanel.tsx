import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { api } from '@/lib/api/endpoints'
import type { ChatCard, ChatHold, ChatReply, ChatTurn } from '@/lib/api/types'
import { errorMessage } from '@/lib/api/client'
import { useSession } from '@/lib/auth'
import { holdStore, parseServerInstant } from '@/lib/holds'
import { ChatIcon, XIcon } from '@/components/icons'
import { Button, cx } from '@/components/ui'

/**
 * The assistant can search, hold, and cancel an unpaid hold, but only as the
 * person who is signed in, and only after they confirm. Confirming payment
 * leaves this panel for the in-app checkout page. Card numbers and the
 * account email are never collected here.
 *
 * The shell owns `open` so the top bar can toggle the panel and make room for
 * it. From 1280px the panel docks beside the page. Below that it covers the
 * right edge, and on a phone it is a sheet that starts under the top bar.
 * The header's close control stays clickable. The launcher stays in the top
 * bar, including on a phone, so it does not cover the hold button.
 */
export function ChatPanel({
  id,
  open,
  onOpenChange,
}: {
  id: string
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const session = useSession()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const setOpen = onOpenChange
  const [draft, setDraft] = useState('')
  const [messages, setMessages] = useState<ChatTurn[]>([])
  const [card, setCard] = useState<ChatCard | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages, card, busy, open])

  if (!session) return null

  const apply = async (reply: ChatReply) => {
    const previous = card
    setMessages((current) => [...current, { role: 'assistant', content: reply.reply }])
    setCard(reply.card)
    if (reply.hold?.hold_expires_at) rememberHold(session.userId, reply.hold)
    const released = previous?.kind === 'cancel' && reply.booking_ref && !reply.hold ? reply.booking_ref : null
    if (released) holdStore.remove(released)
    const next = checkoutPath(reply)
    if (reply.booking_ref || next) {
      // The order list was loaded before this hold existed. Refresh it before
      // opening checkout, or that page thinks the booking belongs to someone else.
      await qc.invalidateQueries({ queryKey: ['bookings'] }).catch(() => undefined)
    }
    if (released) {
      await qc.invalidateQueries({ queryKey: ['search'] }).catch(() => undefined)
      await qc.invalidateQueries({ queryKey: ['seats'] }).catch(() => undefined)
    }
    if (next) {
      setOpen(false)
      navigate(next)
    }
  }

  const send = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || busy) return
    const next = [...messages, { role: 'user' as const, content: trimmed }]
    setMessages(next)
    setDraft('')
    setBusy(true)
    setError(null)
    try {
      await apply(await api.chat(next))
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const confirm = async () => {
    if (!card || busy) return
    setBusy(true)
    setError(null)
    try {
      await apply(await api.confirmChat(card.action_id))
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const decline = async () => {
    if (!card || busy) return
    setBusy(true)
    setError(null)
    try {
      await apply(await api.declineChat(card.action_id))
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    void send(draft)
  }

  const waitingInChinese = /[\u4e00-\u9fff]/.test(messages.findLast((message) => message.role === 'user')?.content ?? '')

  return (
    <>
      {open && (
        <section
          id={id}
          aria-label="Booking assistant"
          className={cx(
            // top-14 matches the phone header (h-14). inset-0 covered that
            // header, so "Close booking assistant" received no clicks.
            'fixed top-14 right-0 bottom-0 left-0 z-50 flex flex-col bg-white print:hidden',
            'md:inset-auto md:top-16 md:right-0 md:bottom-0 md:left-auto md:z-40 md:w-[25rem] md:border-l md:border-slate-200 md:shadow-xl',
            'xl:top-0 xl:shadow-none',
          )}
        >
          <header className="flex items-center gap-3 border-b border-slate-200 px-4 py-3 xl:h-16 xl:py-0">
            <span className="rounded-lg bg-brand-50 p-2 text-brand-800">
              <ChatIcon className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-slate-900">RailLink assistant</p>
              <p className="text-xs text-slate-600">English or 繁體中文 · confirms before it changes a booking</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="tap inline-flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            >
              <XIcon className="size-5" />
              <span className="sr-only">Hide panel</span>
            </button>
          </header>

          <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50 px-4 py-4" aria-live="polite">
            {messages.length === 0 && (
              <p className="text-sm text-slate-600">
                Ask for a train, a saved passenger, or to cancel an unpaid hold. I will check with you before holding or cancelling seats. Payment and account email stay outside this chat.
              </p>
            )}
            {messages.map((message, index) => (
              <p
                key={`${message.role}-${index}`}
                className={
                  message.role === 'user'
                    ? 'ml-10 rounded-lg bg-brand-700 px-3 py-2 text-sm whitespace-pre-wrap text-white'
                    : 'mr-8 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm whitespace-pre-wrap text-slate-900'
                }
              >
                {message.content}
              </p>
            ))}
            {card && (
              <div className="rounded-lg bg-white p-3 text-sm ring-1 ring-brand-700">
                <p className="font-semibold text-brand-900">{card.title}</p>
                <ul className="mt-1 space-y-0.5 text-slate-800">
                  {card.lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button onClick={() => void confirm()} busy={busy}>
                    {card.confirm_label}
                  </Button>
                  <Button variant="secondary" onClick={() => void decline()} disabled={busy}>
                    {card.cancel_label}
                  </Button>
                </div>
              </div>
            )}
            {busy && <p className="text-sm text-slate-600">{waitingInChinese ? '請稍等…' : 'One moment…'}</p>}
            {error && (
              <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-300">
                {error}
              </p>
            )}
            <div ref={bottomRef} />
          </div>

          <form onSubmit={onSubmit} className="pb-safe flex gap-2 border-t border-slate-200 bg-white p-3">
            <label htmlFor="assistant-message" className="sr-only">
              Message the assistant
            </label>
            <input
              ref={inputRef}
              id="assistant-message"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              maxLength={2000}
              autoComplete="off"
              disabled={busy}
              placeholder={waitingInChinese ? '輸入訊息' : 'Message'}
              className="tap min-w-0 flex-1 rounded-lg border border-slate-500 bg-white px-3 text-base text-slate-900 placeholder:text-slate-500 disabled:bg-slate-100"
            />
            <Button type="submit" disabled={busy || !draft.trim()}>
              Send
            </Button>
          </form>
        </section>
      )}

    </>
  )
}

/** Confirming a chat checkout opens this app's review page, never hosted Stripe. */
function checkoutPath(reply: ChatReply): string | null {
  const url = reply.checkout_url?.trim() ?? ''
  const onSite = url.match(/^\/checkout\/(RL-[0-9A-F]+)\/?$/)
  if (onSite) return `/checkout/${onSite[1]}`
  const ref = reply.booking_ref?.trim() ?? ''
  if (url && /^RL-[0-9A-F]+$/.test(ref)) return `/checkout/${ref}`
  return null
}

function rememberHold(userId: number, hold: ChatHold) {
  if (!hold.hold_expires_at) return
  const expiresAt = parseServerInstant(hold.hold_expires_at)
  if (Number.isNaN(expiresAt)) return
  holdStore.add({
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
  })
}
