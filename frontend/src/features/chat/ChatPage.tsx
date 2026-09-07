import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { api } from '@/lib/api/endpoints'
import type { ChatOption, ChatProposal, ChatReply } from '@/lib/api/types'
import { errorMessage } from '@/lib/api/client'
import { formatMoney, hhmm } from '@/lib/format'
import { usePageTitle } from '@/lib/hooks'
import { Button, Card } from '@/components/ui'

type Bubble = { id: number; role: 'user' | 'assistant'; text: string }

const EXAMPLE =
  'Two tickets from Hong Kong West Kowloon to Guangzhou South tomorrow morning, business class, window.'

let nextId = 1

export function ChatPage() {
  usePageTitle('Booking assistant')
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [bubbles, setBubbles] = useState<Bubble[]>([
    {
      id: nextId++,
      role: 'assistant',
      text: `Tell me the trip in your own words, in English or 繁體中文. For example: ${EXAMPLE}`,
    },
  ])
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [latest, setLatest] = useState<ChatReply | null>(null)
  const scroller = useRef<HTMLDivElement>(null)

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight })
  }, [bubbles, latest, busy])

  async function send(text: string, shown = text) {
    const message = text.trim()
    if (!message || busy) return
    setBubbles((current) => [...current, { id: nextId++, role: 'user', text: shown.trim() }])
    setDraft('')
    setBusy(true)
    try {
      const data = await api.chat(message, conversationId)
      // The order list was loaded before this hold existed. Refresh it before
      // opening checkout, or that page thinks the booking belongs to someone else.
      if (data.booking_ref) await qc.invalidateQueries({ queryKey: ['bookings'] })
      setConversationId(data.conversation_id)
      setLatest(data)
      setBubbles((current) => [...current, { id: nextId++, role: 'assistant', text: data.reply }])
      if (data.checkout_path) navigate(data.checkout_path)
    } catch (error) {
      setBubbles((current) => [...current, { id: nextId++, role: 'assistant', text: errorMessage(error) }])
    } finally {
      setBusy(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    void send(draft)
  }

  return (
    <>
      <h1 id="page-title" tabIndex={-1} className="text-2xl font-bold tracking-tight">
        Booking assistant
      </h1>
      <p className="mt-1 mb-4 text-sm text-slate-600">
        I can search, pick seats, and hold them. I will ask before I hold anything, and payment stays on the usual page.
      </p>

      <div
        ref={scroller}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Conversation"
        className="mb-4 max-h-[28rem] space-y-3 overflow-y-auto pr-1"
      >
        {bubbles.map((bubble) => (
          <p
            key={bubble.id}
            className={
              bubble.role === 'user'
                ? 'ml-8 whitespace-pre-wrap rounded-2xl bg-brand-800 px-4 py-2.5 text-white'
                : 'mr-8 whitespace-pre-wrap rounded-2xl bg-white px-4 py-2.5 text-slate-800 ring-1 ring-slate-200'
            }
          >
            <span className="sr-only">{bubble.role === 'user' ? 'You said: ' : 'Assistant: '}</span>
            {bubble.text}
          </p>
        ))}
        {busy && (
          <p className="mr-8 rounded-2xl bg-white px-4 py-2.5 text-slate-500 ring-1 ring-slate-200" role="status">
            Looking that up…
          </p>
        )}
      </div>

      {latest?.proposal && latest.awaiting !== 'choice' && <ProposalCard proposal={latest.proposal} />}

      {latest?.awaiting === 'choice' && latest.options.length > 0 && (
        <div className="mb-4 flex flex-col gap-2">
          {latest.options.map((option) => (
            <OptionButton key={option.index} option={option} disabled={busy} onPick={(text) => void send(text)} />
          ))}
        </div>
      )}

      <div className="mb-4 flex flex-wrap gap-2">
        {latest?.awaiting === 'class' && (
          <Button disabled={busy} onClick={() => void send('Use standard class')}>
            Use standard class
          </Button>
        )}
        {latest?.awaiting === 'hold' && (
          <Button disabled={busy} onClick={() => void send('Hold these seats')}>
            Hold these seats
          </Button>
        )}
        {latest?.awaiting === 'pay' && (
          <Button disabled={busy} onClick={() => void send('Continue to payment')}>
            Continue to payment
          </Button>
        )}
        {(latest?.awaiting === 'hold' || latest?.awaiting === 'class' || latest?.awaiting === 'pay') && (
          <Button variant="secondary" disabled={busy} onClick={() => void send('Not now')}>
            Not now
          </Button>
        )}
      </div>

      <Card>
        <form onSubmit={submit} className="space-y-3">
          <label htmlFor="chat-message" className="block text-sm font-medium text-slate-800">
            Message
          </label>
          <textarea
            id="chat-message"
            rows={3}
            value={draft}
            disabled={busy}
            placeholder="Where to, when, and how many tickets?"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                void send(draft)
              }
            }}
            className="block w-full rounded-xl border border-slate-500 bg-white px-3 py-2.5 text-base text-slate-900 placeholder:text-slate-500"
          />
          <Button type="submit" busy={busy} disabled={busy || !draft.trim()}>
            Send
          </Button>
        </form>
      </Card>
    </>
  )
}

function ProposalCard({ proposal }: { proposal: ChatProposal }) {
  const klass = proposal.seat_class === 'business' ? 'Business' : 'Standard'
  return (
    <Card className="mb-4">
      <p className="font-semibold">
        {proposal.train_code} · {hhmm(proposal.depart_at)}
      </p>
      <p className="text-sm text-slate-600">
        {proposal.origin} → {proposal.destination} · {proposal.service_date}
      </p>
      <ul className="mt-2 space-y-1 text-sm">
        {proposal.seat_nos.map((seat, index) => (
          <li key={seat}>
            {klass} {seat}
            {proposal.seat_positions[index] ? ` · ${proposal.seat_positions[index]}` : ''} ·{' '}
            {proposal.passenger_names[index]}
          </li>
        ))}
      </ul>
      <p className="mt-2 font-semibold">Total {formatMoney(proposal.total_fare)}</p>
      {proposal.note && <p className="mt-1 text-sm text-slate-600">{proposal.note}</p>}
    </Card>
  )
}

function OptionButton({
  option,
  disabled,
  onPick,
}: {
  option: ChatOption
  disabled: boolean
  onPick: (text: string) => void
}) {
  const label = `${option.index}. ${option.train_code} ${hhmm(option.depart_at)} ${option.origin} → ${option.destination}`
  return (
    <Button variant="secondary" disabled={disabled} onClick={() => onPick(`option ${option.index}`)}>
      {label} · {formatMoney(option.fare)}
    </Button>
  )
}
