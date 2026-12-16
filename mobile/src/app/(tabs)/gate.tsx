import { useRef, useState } from 'react'
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { useRouter } from 'expo-router'
import { Alert, Button } from '@/components/ui'
import { api, errorMessage } from '@/lib/api'
import { useSession } from '@/lib/auth'
import { formatDate, hhmm, type Ticket } from '@/lib/rail'
import { colors, space } from '@/lib/theme'

type Outcome = { result: 'admitted' | 'already_used'; ticket: Ticket & { user_email?: string } }

export default function GateScreen() {
  const session = useSession()
  const router = useRouter()
  const [permission, requestPermission] = useCameraPermissions()
  const [cameraOn, setCameraOn] = useState(false)
  const [cameraError, setCameraError] = useState<string | null>(null)
  const [manual, setManual] = useState('')
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const scanning = useRef(false)
  const rejected = useRef<string | null>(null)

  const submit = async (code: string, camera = false) => {
    const text = code.trim()
    if (!text || scanning.current || (camera && rejected.current === text)) return
    scanning.current = true
    rejected.current = null
    setPending(true)
    setFailure(null)
    setOutcome(null)
    try {
      setOutcome(await api.admin.scan(text))
    } catch (error) {
      rejected.current = text
      setFailure(errorMessage(error))
    } finally {
      scanning.current = false
      setPending(false)
    }
  }

  const scanNext = () => {
    rejected.current = null
    setOutcome(null)
    setFailure(null)
    setManual('')
  }

  const startCamera = async () => {
    setCameraError(null)
    const result = permission?.granted ? permission : await requestPermission()
    if (!result.granted) {
      setCameraError('The camera is unavailable. Type the code instead, or allow camera access.')
      return
    }
    setCameraOn(true)
  }

  if (!session) {
    return (
      <View style={styles.page}>
        <Alert tone="warning" title="Sign in as staff">The gate is only for an admin account.</Alert>
        <Button label="Sign in" onPress={() => router.push({ pathname: '/login', params: { next: '/gate' } })} />
      </View>
    )
  }
  if (!session.isAdmin) {
    return (
      <View style={styles.page}>
        <Alert title="This account cannot check tickets">Sign in with an admin account to use the gate.</Alert>
      </View>
    )
  }

  const ticket = outcome?.ticket
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Text style={styles.lead}>Point the camera at the passenger’s QR code, or type the signed code.</Text>
      {cameraOn ? (
        <View style={styles.cameraWrap}>
          <CameraView
            style={styles.camera}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={pending || outcome ? undefined : ({ data }) => {
              if (data.startsWith('RAILLINK:')) void submit(data, true)
            }}
          />
          <Text style={styles.meta}>Camera on. A recognised ticket code is checked automatically.</Text>
        </View>
      ) : (
        <Button label="Use camera" onPress={() => void startCamera()} />
      )}
      {cameraError ? <Alert tone="warning">{cameraError}</Alert> : null}

      <Text style={styles.label}>Ticket code</Text>
      <TextInput
        accessibilityLabel="Ticket code"
        value={manual}
        onChangeText={setManual}
        autoCapitalize="none"
        autoCorrect={false}
        multiline
        placeholder="RAILLINK:2:…"
        style={styles.input}
      />
      <Button label={pending ? 'Checking…' : 'Check code'} busy={pending} disabled={!manual.trim()} onPress={() => void submit(manual)} />
      {failure ? (
        <>
          <Alert>{failure}</Alert>
          <Button label="Scan next ticket" tone="secondary" onPress={scanNext} />
        </>
      ) : null}
      {outcome && ticket && (
        <View accessibilityLiveRegion="polite" style={[styles.result, outcome.result === 'admitted' ? styles.ok : styles.warn]}>
          <Text style={styles.resultTitle}>{outcome.result === 'admitted' ? 'Checked in' : 'Already checked in'}</Text>
          <Text style={styles.resultName}>{ticket.passenger_name}</Text>
          <Text>
            {ticket.train_code} · {formatDate(ticket.service_date)} · {hhmm(ticket.depart_at)}
          </Text>
          <Text>
            Seat {ticket.seat_no} · {ticket.origin} to {ticket.destination}
          </Text>
          <Text style={styles.ref}>{ticket.booking_ref}</Text>
          {outcome.result === 'already_used' ? (
            <Text>This code was already accepted. Do not let the passenger through again.</Text>
          ) : null}
          <Button label="Scan next ticket" tone="secondary" onPress={scanNext} />
        </View>
      )}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  lead: { color: colors.muted },
  cameraWrap: { gap: 8 },
  camera: { height: 280, borderRadius: 16, overflow: 'hidden', backgroundColor: '#000' },
  meta: { color: colors.muted },
  label: { fontWeight: '600', color: colors.text },
  input: {
    minHeight: space.tap,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 12,
    backgroundColor: colors.white,
    fontSize: 14,
  },
  result: { borderRadius: 16, padding: 16, gap: 6 },
  ok: { backgroundColor: colors.okBg },
  warn: { backgroundColor: colors.warningBg },
  resultTitle: { fontSize: 18, fontWeight: '700', color: colors.text },
  resultName: { fontWeight: '700', color: colors.text },
  ref: { fontFamily: 'monospace' },
})
