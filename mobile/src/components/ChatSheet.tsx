import { useState } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useRouter } from 'expo-router'
import { Button } from '@/components/ui'
import { api } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { chatCheckoutPath } from '@/lib/chat'
import { chatHold, emptyChat, submitChat, type ChatAction } from '../../../shared/src/chat'
import { holdStore } from '@/lib/holds'
import { keys, queryClient } from '@/lib/queryClient'
import { colors, space } from '@/lib/theme'

/** Booking assistant. A hold or cancel needs the server's confirmation card, and payment opens checkout. */
export function ChatSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const session = useSession()
  const router = useRouter()
  const [chat, setChat] = useState(emptyChat)
  const { draft, messages, card, busy, error } = chat
  const setDraft = (draft: string) => setChat((current) => ({ ...current, draft }))

  if (!session) return null

  const respond = (action: ChatAction) =>
    submitChat(api, action, chat, setChat, async (reply) => {
      const hold = chatHold(session.userId, reply.hold)
      if (hold) holdStore.add(hold)
      const released = card?.kind === 'cancel' && reply.booking_ref && !reply.hold ? reply.booking_ref : null
      if (released) holdStore.remove(released)
      const next = chatCheckoutPath(reply)
      if (hold || reply.booking_ref || next) {
        await queryClient
          .invalidateQueries({ queryKey: keys.bookings(session.userId) })
          .catch(() => undefined)
      }
      if (reply.hold || released) {
        void queryClient.invalidateQueries({ queryKey: keys.searchRoot }).catch(() => undefined)
        void queryClient.invalidateQueries({ queryKey: ['seats'] }).catch(() => undefined)
      }
      if (next) {
        onClose()
        router.push(next)
      }
    })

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
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Hide assistant"
            onPress={onClose}
            style={styles.close}
          >
            <Text style={styles.closeText}>Close</Text>
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.thread}>
          {messages.length === 0 ? (
            <Text style={styles.intro}>
              Ask for a train, a saved passenger, or to cancel an unpaid hold. I will check with you before
              holding or cancelling seats. Payment and account email stay outside this chat.
            </Text>
          ) : null}
          {messages.map((message, index) => (
            <Text
              key={`${message.role}-${index}`}
              style={message.role === 'user' ? styles.user : styles.assistant}
            >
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
              <Button label={card.confirm_label} busy={busy} onPress={() => void respond('confirm')} />
              <Button
                label={card.cancel_label}
                tone="secondary"
                disabled={busy}
                onPress={() => void respond('decline')}
              />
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
          <Button label="Send" disabled={busy || !draft.trim()} onPress={() => void respond('send')} />
        </View>
      </SafeAreaView>
    </Modal>
  )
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
  user: {
    alignSelf: 'flex-end',
    maxWidth: '85%',
    backgroundColor: colors.brand700,
    color: colors.white,
    borderRadius: 12,
    padding: 12,
    overflow: 'hidden',
  },
  assistant: {
    alignSelf: 'flex-start',
    maxWidth: '85%',
    backgroundColor: colors.white,
    color: colors.text,
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: 'hidden',
  },
  card: {
    backgroundColor: colors.white,
    borderRadius: 12,
    padding: 12,
    gap: 8,
    borderWidth: 1,
    borderColor: colors.brand700,
  },
  cardTitle: { color: colors.brand800, fontWeight: '700', fontSize: 16 },
  cardLine: { color: colors.text },
  error: { color: colors.danger, backgroundColor: colors.dangerBg, borderRadius: 12, padding: 12 },
  composer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    backgroundColor: colors.white,
    borderTopWidth: 1,
    borderColor: colors.line,
  },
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
