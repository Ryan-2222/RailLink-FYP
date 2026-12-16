import { useState } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { Button } from '@/components/ui'
import { ApiError, api, errorMessage } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { chatCheckoutPath, type ChatCard, type ChatHold, type ChatReply, type ChatTurn } from '@/lib/chat'
import { holdStore } from '@/lib/holds'
import { keys, queryClient } from '@/lib/queryClient'
import { parseServerInstant } from '@/lib/rail'
import { colors, space } from '@/lib/theme'

/** Booking assistant. A hold or cancel needs the server's confirmation card, and payment opens checkout. */
export function ChatSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const session = useSession()
  const router = useRouter()
  const [draft, setDraft] = useState('')
  const [messages, setMessages] = useState<ChatTurn[]>([])
  const [card, setCard] = useState<ChatCard | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!session) return null

  const apply = async (reply: ChatReply) => {
    const previous = card
    setMessages((current) => [...current, { role: 'assistant', content: reply.reply }])
    setCard(reply.card)
    if (reply.hold?.hold_expires_at) rememberHold(session.userId, reply.hold)
    const released = previous?.kind === 'cancel' && reply.booking_ref && !reply.hold ? reply.booking_ref : null
    if (released) holdStore.remove(released)
    const next = chatCheckoutPath(reply)
    if (reply.booking_ref || next) {
      void queryClient.invalidateQueries({ queryKey: ['bookings'] }).catch(() => undefined)
    }
    if (reply.hold || released) {
      void queryClient.invalidateQueries({ queryKey: keys.searchRoot }).catch(() => undefined)
      void queryClient.invalidateQueries({ queryKey: ['seats'] }).catch(() => undefined)
    }
    if (next) {
      onClose()
      router.push(next)
    }
  }

  const send = async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || busy) return
    const prior = messages
    const next = [...prior, { role: 'user' as const, content: trimmed }]
    setMessages(next)
    setDraft('')
    setBusy(true)
    setError(null)
    try {
      await apply(await api.chat(next))
    } catch (caught) {
      setMessages(prior)
      setDraft(trimmed)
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
      if (caught instanceof ApiError && (caught.status === 404 || caught.status === 409)) {
        setCard(null)
      }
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
      if (caught instanceof ApiError && (caught.status === 404 || caught.status === 409)) {
        setCard(null)
      }
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }


  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.screen}>
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text accessibilityRole="header" style={styles.title}>
              RailLink assistant
            </Text>
            <Text style={styles.subtitle}>English only · confirms before it changes a booking</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Hide assistant" onPress={onClose} style={styles.close}>
            <Text style={styles.closeText}>Close</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.thread}>
          {messages.length === 0 ? (
            <Text style={styles.intro}>
              Ask for a train, a saved passenger, or to cancel an unpaid hold. I will check with you before holding or cancelling seats. Payment and account email stay outside this chat.
            </Text>
          ) : null}
          {messages.map((message, index) => (
            <Text key={`${message.role}-${index}`} style={message.role === 'user' ? styles.user : styles.assistant}>
              {message.content}
            </Text>
          ))}
          {card ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>{card.title}</Text>
              {card.lines.map((line) => (
                <Text key={line} style={styles.cardLine}>
                  {line}
                </Text>
              ))}
              <Button label={card.confirm_label} busy={busy} onPress={() => void confirm()} />
              <Button label={card.cancel_label} tone="secondary" disabled={busy} onPress={() => void decline()} />
            </View>
          ) : null}
          {busy ? <Text style={styles.intro}>One moment…</Text> : null}
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
        </ScrollView>
        <View style={styles.composer}>
          <TextInput
            accessibilityLabel="Message the assistant"
            value={draft}
            onChangeText={setDraft}
            maxLength={2000}
            editable={!busy}
            placeholder="Message"
            style={styles.input}
          />
          <Button label="Send" disabled={busy || !draft.trim()} onPress={() => void send(draft)} />
        </View>
      </SafeAreaView>
    </Modal>
  )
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
  void queryClient.invalidateQueries({ queryKey: keys.bookings(userId) })
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    backgroundColor: colors.brand800,
  },
  headerText: { flex: 1, gap: 2 },
  title: { color: colors.white, fontSize: 18, fontWeight: '700' },
  subtitle: { color: colors.brand100, fontSize: 12 },
  close: { minHeight: space.tap, justifyContent: 'center', paddingHorizontal: 8 },
  closeText: { color: colors.white, fontWeight: '700' },
  thread: { padding: 16, gap: 12 },
  intro: { color: colors.muted, fontSize: 15, lineHeight: 21 },
  user: { alignSelf: 'flex-end', maxWidth: '85%', backgroundColor: colors.brand700, color: colors.white, borderRadius: 12, padding: 12, overflow: 'hidden' },
  assistant: { alignSelf: 'flex-start', maxWidth: '85%', backgroundColor: colors.white, color: colors.text, borderRadius: 12, padding: 12, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  card: { backgroundColor: colors.white, borderRadius: 12, padding: 12, gap: 8, borderWidth: 1, borderColor: colors.brand700 },
  cardTitle: { color: colors.brand800, fontWeight: '700', fontSize: 16 },
  cardLine: { color: colors.text },
  error: { color: colors.danger, backgroundColor: colors.dangerBg, borderRadius: 12, padding: 12 },
  composer: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, backgroundColor: colors.white, borderTopWidth: 1, borderColor: colors.line },
  input: {
    flex: 1,
    minHeight: space.tap,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    fontSize: 16,
    color: colors.text,
    backgroundColor: colors.white,
  },
})
