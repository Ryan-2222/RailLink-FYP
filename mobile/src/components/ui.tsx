import type { ReactNode } from 'react'
import { Modal, Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native'
import { colors, space } from '@/lib/theme'

export function Alert({ tone = 'error', title, children }: { tone?: 'error' | 'warning' | 'ok'; title?: string; children: ReactNode }) {
  const palette =
    tone === 'ok'
      ? { bg: colors.okBg, fg: colors.ok, label: 'Done' }
      : tone === 'warning'
        ? { bg: colors.warningBg, fg: colors.warning, label: 'Note' }
        : { bg: colors.dangerBg, fg: colors.danger, label: 'Error' }
  return (
    <View accessibilityRole="alert" style={[styles.alert, { backgroundColor: palette.bg }]}>
      <Text style={[styles.alertLabel, { color: palette.fg }]}>{title ?? palette.label}</Text>
      <Text style={[styles.alertBody, { color: palette.fg }]}>{children}</Text>
    </View>
  )
}

export function Button({
  label,
  onPress,
  disabled,
  busy,
  tone = 'primary',
}: {
  label: string
  onPress: () => void
  disabled?: boolean
  busy?: boolean
  tone?: 'primary' | 'secondary' | 'danger'
}) {
  const off = disabled || busy
  const background = tone === 'danger' ? colors.danger : tone === 'secondary' ? colors.white : colors.brand700
  const color = tone === 'secondary' ? colors.brand800 : colors.white
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(off), busy: Boolean(busy) }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: background, borderColor: tone === 'secondary' ? colors.border : background, opacity: off ? 0.55 : pressed ? 0.85 : 1 },
      ]}
    >
      <Text style={[styles.buttonText, { color }]}>{label}</Text>
    </Pressable>
  )
}

export function Field({
  label,
  value,
  onChangeText,
  error,
  hint,
  secure,
  keyboard,
  autoComplete,
}: {
  label: string
  value: string
  onChangeText: (value: string) => void
  error?: string
  hint?: string
  secure?: boolean
  keyboard?: TextInputProps['keyboardType']
  autoComplete?: TextInputProps['autoComplete']
}) {
  return (
    <View style={styles.field}>
      <Text accessible={false} style={styles.label}>
        {label}
      </Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        secureTextEntry={secure}
        keyboardType={keyboard}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete={autoComplete}
        style={[styles.input, error ? styles.inputError : null]}
      />
      {hint && !error ? <Text style={styles.hint}>{hint}</Text> : null}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </View>
  )
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>
}

export function Loading({ label }: { label: string }) {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} style={styles.loading}>
      <Text style={styles.loadingText}>{label}</Text>
    </View>
  )
}

export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger,
  onConfirm,
  onCancel,
}: {
  title: string
  body: string
  confirmLabel: string
  cancelLabel: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.modalBackdrop}>
        <View accessibilityViewIsModal accessibilityRole="alert" style={styles.modal}>
          <Text accessibilityRole="header" style={styles.modalTitle}>
            {title}
          </Text>
          <Text style={styles.modalBody}>{body}</Text>
          <Button label={cancelLabel} tone="secondary" onPress={onCancel} />
          <Button label={confirmLabel} tone={danger ? 'danger' : 'primary'} onPress={onConfirm} />
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  alert: { borderRadius: 12, padding: 12, gap: 4 },
  alertLabel: { fontWeight: '700' },
  alertBody: { fontSize: 15, lineHeight: 21 },
  button: {
    minHeight: space.tap,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderWidth: 1,
  },
  buttonText: { fontSize: 16, fontWeight: '700' },
  field: { gap: 6 },
  label: { color: colors.text, fontWeight: '600' },
  input: {
    minHeight: space.tap,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    fontSize: 16,
    color: colors.text,
    backgroundColor: colors.white,
  },
  inputError: { borderColor: colors.danger },
  hint: { color: colors.muted, fontSize: 13 },
  error: { color: colors.danger, fontSize: 14 },
  card: { backgroundColor: colors.white, borderRadius: 16, padding: 16, gap: 12, borderWidth: 1, borderColor: colors.line },
  loading: { padding: 24 },
  loadingText: { color: colors.muted, fontSize: 16 },
  modalBackdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(15, 23, 42, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    zIndex: 20,
  },
  modal: { backgroundColor: colors.white, borderRadius: 16, padding: 16, gap: 12, width: '100%', maxWidth: 420 },
  modalTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  modalBody: { color: colors.text, fontSize: 15, lineHeight: 21 },
})
