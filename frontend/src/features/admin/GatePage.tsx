import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api } from '@/lib/api/endpoints'
import { errorMessage } from '@/lib/api/client'
import type { AdminTicket } from '@/lib/api/types'
import { formatDate, hhmm } from '@/lib/format'
import { stationLabel } from '@/lib/stations'
import { usePageTitle } from '@/lib/hooks'
import { Alert, Button, Card, PageHeader, StatusChip } from '@/components/ui'

type ScanResult = { result: 'admitted' | 'already_used'; ticket: AdminTicket }

interface Detector {
  detect(source: HTMLVideoElement): Promise<{ rawValue: string }[]>
}

function detector(): Detector | null {
  const Ctor = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => Detector }).BarcodeDetector
  if (!Ctor) return null
  return new Ctor({ formats: ['qr_code'] })
}

export function GatePage() {
  usePageTitle('Admin · Check tickets')
  const qc = useQueryClient()
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const mountedRef = useRef(true)
  const scanning = useRef(false)
  const rejected = useRef<string | null>(null)
  const [cameraOn, setCameraOn] = useState(false)
  const [cameraError, setCameraError] = useState<string | null>(null)
  const [manual, setManual] = useState('')
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<ScanResult | null>(null)
  const canScan = useMemo(
    () => typeof (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector === 'function',
    [],
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      streamRef.current?.getTracks().forEach((track) => track.stop())
    }
  }, [])

  useEffect(() => {
    if (!cameraOn || pending || outcome) return
    const reader = detector()
    const video = videoRef.current
    if (!reader || !video) return
    let stopped = false

    const tick = async () => {
      if (stopped) return
      if (video.readyState >= 2 && !scanning.current) {
        try {
          const codes = await reader.detect(video)
          const value = codes.find((code) => code.rawValue.startsWith('RAILLINK:') && code.rawValue.trim() !== rejected.current)?.rawValue
          if (!stopped && value) void submit(value, true)
        } catch {
          // A single missed frame is not a failure.
        }
      }
      if (!stopped) requestAnimationFrame(() => void tick())
    }
    void tick()
    return () => {
      stopped = true
    }
  }, [cameraOn, pending, outcome])

  async function submit(code: string, camera = false) {
    const text = code.trim()
    if (!text || scanning.current || (camera && rejected.current === text)) return
    scanning.current = true
    rejected.current = null
    setPending(true)
    setFailure(null)
    setOutcome(null)
    try {
      const scanned = await api.admin.scan(text)
      setOutcome(scanned)
      void qc.invalidateQueries({ queryKey: ['admin', 'tickets'] })
      void qc.invalidateQueries({ queryKey: ['admin', 'booking-events'] })
      void qc.invalidateQueries({ queryKey: ['admin', 'analytics'] })
    } catch (error) {
      rejected.current = text
      setFailure(errorMessage(error))
    } finally {
      scanning.current = false
      setPending(false)
    }
  }

  const startCamera = async () => {
    setCameraError(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      if (!mountedRef.current) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      streamRef.current = stream
      if (videoRef.current) videoRef.current.srcObject = stream
      setCameraOn(true)
    } catch {
      setCameraError('The camera is unavailable. Type the code instead, or allow camera access.')
    }
  }

  const scanNext = () => {
    rejected.current = null
    setOutcome(null)
    setFailure(null)
    setManual('')
  }

  const onManual = (event: FormEvent) => {
    event.preventDefault()
    void submit(manual)
  }

  const ticket = outcome?.ticket

  return (
    <>
      <PageHeader title="Check tickets" subtitle="Point the camera at the passenger’s QR code." />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:gap-6">
        <div className="space-y-4">
          <Card>
            <video
              ref={videoRef}
              muted
              playsInline
              autoPlay
              className={cameraOn ? 'aspect-square w-full rounded-lg bg-black object-cover' : 'hidden'}
            />
            {cameraOn && <p className="sr-only">Camera on. A recognised ticket code is checked automatically.</p>}
            {!cameraOn && canScan && (
              <Button block onClick={() => void startCamera()}>
                Use camera
              </Button>
            )}
            {!canScan && (
              <p className="text-sm text-slate-700">This browser cannot scan QR codes. Paste the code from the ticket below.</p>
            )}
            {cameraError && (
              <div className="mt-3">
                <Alert kind="warning">{cameraError}</Alert>
              </div>
            )}
          </Card>

          <Card>
            <form onSubmit={onManual} className="space-y-2">
              <label htmlFor="gate-code" className="block text-sm font-medium text-slate-800">
                Ticket code
              </label>
              <input
                id="gate-code"
                value={manual}
                onChange={(event) => setManual(event.target.value)}
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="RAILLINK:2:…"
                className="tap block w-full rounded-lg border border-slate-500 bg-white px-3 py-2.5 font-mono text-sm"
              />
              <Button type="submit" variant="secondary" block busy={pending} disabled={!manual.trim()}>
                {pending ? 'Checking…' : 'Check code'}
              </Button>
            </form>
          </Card>
        </div>

        <div className="space-y-4">
          {failure && (
            <>
              <Alert kind="error">{failure}</Alert>
              <Button variant="secondary" onClick={scanNext}>Scan next ticket</Button>
            </>
          )}

          {outcome && ticket ? (
            <section
              aria-live="polite"
              className={
                outcome.result === 'admitted'
                  ? 'rounded-lg bg-green-50 p-4 ring-1 ring-green-300 lg:p-6'
                  : 'rounded-lg bg-amber-50 p-4 ring-1 ring-amber-300 lg:p-6'
              }
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-bold lg:text-2xl">{outcome.result === 'admitted' ? 'Checked in' : 'Already checked in'}</h2>
                <StatusChip status={ticket.status} />
              </div>
              <p className="mt-2 font-semibold lg:text-lg">{ticket.passenger_name}</p>
              <p className="text-sm text-slate-800 lg:text-base">
                {ticket.train_code} · {formatDate(ticket.service_date)} · {hhmm(ticket.depart_at)}
              </p>
              <p className="text-sm text-slate-800 lg:text-base">
                Seat {ticket.seat_no} · {stationLabel(ticket.origin)} → {stationLabel(ticket.destination)}
              </p>
              <p className="mt-1 font-mono text-sm text-slate-700">{ticket.booking_ref}</p>
              {outcome.result === 'already_used' && (
                <p className="mt-2 text-sm text-amber-950">This code was already accepted. Do not let the passenger through again.</p>
              )}
              <Button className="mt-4" variant="secondary" onClick={scanNext}>
                Scan next ticket
              </Button>
            </section>
          ) : (
            !failure && (
              <p className="hidden rounded-lg border-2 border-dashed border-slate-300 px-6 py-10 text-center text-sm text-slate-600 lg:block">
                The result of each check shows here.
              </p>
            )
          )}
        </div>
      </div>
    </>
  )
}
