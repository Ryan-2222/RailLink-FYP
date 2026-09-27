import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useMemo, useState, type FormEvent } from 'react'
import { Navigate, NavLink, Route, Routes, useNavigate, useParams } from 'react-router'
import { api } from '@/lib/api/endpoints'
import { errorMessage } from '@/lib/api/client'
import type { BookingEvent, Schedule, ScheduleIn, Station, StopIn, Train } from '@/lib/api/types'
import { formatDate, formatMoney, hhmm, todayIso } from '@/lib/format'
import { stationLabel } from '@/lib/stations'
import { usePageTitle } from '@/lib/hooks'
import { toast } from '@/lib/toast'
import { PlusIcon, TrashIcon } from '@/components/icons'
import { Alert, Button, Card, cx, Dialog, Empty, Field, LoadingList, PageHeader, StatusChip } from '@/components/ui'
import { AnalyticsPage } from './AnalyticsPage'
import { GatePage } from './GatePage'

const adminKeys = {
  stations: ['admin', 'stations'] as const,
  trains: ['admin', 'trains'] as const,
  schedules: (date: string) => ['admin', 'schedules', date] as const,
  tickets: ['admin', 'tickets'] as const,
  bookingEvents: (ref: string, date: string) => ['admin', 'booking-events', ref, date] as const,
}

const sections = [
  { to: 'gate', label: 'Gate' },
  { to: 'analytics', label: 'Analytics' },
  { to: 'stations', label: 'Stations' },
  { to: 'trains', label: 'Trains' },
  { to: 'runs', label: 'Runs' },
  { to: 'tickets', label: 'Tickets' },
  { to: 'audit', label: 'Audit' },
]

export default function AdminRoutes() {
  return (
    <>
      <nav aria-label="Admin sections" className="-mx-4 mb-4 overflow-x-auto px-4">
        <ul className="flex gap-2">
          {sections.map((s) => (
            <li key={s.to}>
              <NavLink
                to={`/admin/${s.to}`}
                className={({ isActive }) =>
                  cx(
                    'tap inline-flex items-center rounded-full px-4 font-medium ring-1',
                    isActive ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-slate-800 ring-slate-400',
                  )
                }
              >
                {s.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <Routes>
        <Route index element={<Navigate to="gate" replace />} />
        <Route path="gate" element={<GatePage />} />
        <Route path="analytics" element={<AnalyticsPage />} />
        <Route path="stations" element={<StationsAdmin />} />
        <Route path="trains" element={<TrainsAdmin />} />
        <Route path="runs" element={<RunsAdmin />} />
        <Route path="runs/new" element={<RunForm />} />
        <Route path="runs/:id" element={<RunForm />} />
        <Route path="tickets" element={<TicketsAdmin />} />
        <Route path="audit" element={<AuditAdmin />} />
      </Routes>
    </>
  )
}

/* Stations and trains share one editable-list pattern ------------------- */

interface Column<T> {
  key: keyof T & string
  label: string
  type?: 'text' | 'number'
}

function EditableList<T extends { id: number }>({
  title,
  noun,
  queryKey,
  load,
  create,
  update,
  remove,
  columns,
  blank,
  describe,
}: {
  title: string
  noun: string
  queryKey: readonly unknown[]
  load: () => Promise<T[]>
  create: (body: Omit<T, 'id'>) => Promise<T>
  update: (id: number, body: Omit<T, 'id'>) => Promise<T>
  remove: (id: number) => Promise<void>
  columns: Column<T>[]
  blank: Omit<T, 'id'>
  describe: (item: T) => string
}) {
  usePageTitle(`Admin · ${title}`)
  const qc = useQueryClient()
  const list = useQuery({ queryKey, queryFn: load })
  const [editing, setEditing] = useState<{ id: number | null; values: Omit<T, 'id'> } | null>(null)
  const [deleting, setDeleting] = useState<T | null>(null)

  const save = useMutation({
    mutationFn: (e: { id: number | null; values: Omit<T, 'id'> }) => (e.id === null ? create(e.values) : update(e.id, e.values)),
    onSuccess: () => {
      setEditing(null)
      toast.success(`${noun} saved`)
      void qc.invalidateQueries({ queryKey })
      void qc.invalidateQueries({ queryKey: ['stations'] })
    },
  })
  const del = useMutation({
    mutationFn: (id: number) => remove(id),
    onSuccess: () => {
      setDeleting(null)
      toast.success(`${noun} deleted`)
      void qc.invalidateQueries({ queryKey })
      void qc.invalidateQueries({ queryKey: ['stations'] })
    },
  })

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (editing && !save.isPending) save.mutate(editing)
  }

  return (
    <>
      <PageHeader
        title={title}
        action={
          <Button
            onClick={() => {
              save.reset()
              setEditing({ id: null, values: { ...blank } })
            }}
          >
            <PlusIcon className="size-5" /> Add
          </Button>
        }
      />
      {list.isPending ? (
        <LoadingList label={`Loading ${title.toLowerCase()}`} />
      ) : list.isError ? (
        <Alert kind="error">{errorMessage(list.error)}</Alert>
      ) : list.data.length === 0 ? (
        <Empty title={`No ${title.toLowerCase()} yet`} />
      ) : (
        <ul className="divide-y divide-slate-200 rounded-2xl bg-white ring-1 ring-slate-200">
          {list.data.map((item) => (
            <li key={item.id} className="flex items-center gap-2 px-4 py-2">
              <span className="flex-1">{describe(item)}</span>
              <Button
                variant="ghost"
                onClick={() => {
                  save.reset()
                  const { id, ...values } = item
                  setEditing({ id, values: values as Omit<T, 'id'> })
                }}
              >
                Edit<span className="sr-only"> {describe(item)}</span>
              </Button>
              <button
                type="button"
                onClick={() => {
                  del.reset()
                  setDeleting(item)
                }}
                className="tap inline-flex items-center justify-center rounded-xl text-red-700 hover:bg-red-50"
              >
                <TrashIcon className="size-5" />
                <span className="sr-only">Delete {describe(item)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={editing !== null}
        title={editing?.id === null ? `Add ${noun.toLowerCase()}` : `Edit ${noun.toLowerCase()}`}
        onClose={() => setEditing(null)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" form="admin-edit" busy={save.isPending}>
              Save
            </Button>
          </>
        }
      >
        <form id="admin-edit" onSubmit={submit} className="space-y-3">
          {save.isError && <Alert kind="error">{errorMessage(save.error)}</Alert>}
          {editing &&
            columns.map((c) => (
              <Field
                key={c.key}
                label={c.label}
                type={c.type ?? 'text'}
                required
                value={String((editing.values as Record<string, unknown>)[c.key] ?? '')}
                onChange={(e) =>
                  setEditing({
                    ...editing,
                    values: { ...editing.values, [c.key]: c.type === 'number' ? Number(e.target.value) : e.target.value },
                  })
                }
              />
            ))}
        </form>
      </Dialog>

      <Dialog
        open={deleting !== null}
        title={`Delete ${deleting ? describe(deleting) : ''}?`}
        onClose={() => setDeleting(null)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setDeleting(null)} autoFocus>
              Keep
            </Button>
            <Button variant="danger" busy={del.isPending} onClick={() => deleting && !del.isPending && del.mutate(deleting.id)}>
              Delete
            </Button>
          </>
        }
      >
        {del.isError ? <Alert kind="error">{errorMessage(del.error)}</Alert> : <p>This cannot be undone.</p>}
      </Dialog>
    </>
  )
}

function StationsAdmin() {
  return (
    <EditableList<Station>
      title="Stations"
      noun="Station"
      queryKey={adminKeys.stations}
      load={api.admin.stations}
      create={api.admin.createStation}
      update={api.admin.updateStation}
      remove={api.admin.deleteStation}
      columns={[
        { key: 'code', label: 'Code' },
        { key: 'name', label: 'Name' },
      ]}
      blank={{ code: '', name: '' }}
      describe={(s) => `${stationLabel(s.name)} (${s.code})`}
    />
  )
}

function TrainsAdmin() {
  return (
    <EditableList<Train>
      title="Trains"
      noun="Train"
      queryKey={adminKeys.trains}
      load={api.admin.trains}
      create={api.admin.createTrain}
      update={api.admin.updateTrain}
      remove={api.admin.deleteTrain}
      columns={[
        { key: 'code', label: 'Train code' },
        { key: 'capacity', label: 'Seats', type: 'number' },
        { key: 'business_rows', label: 'Business rows (2+1, at the front)', type: 'number' },
      ]}
      blank={{ code: '', capacity: 16, business_rows: 0 }}
      describe={(t) => `${t.code} · ${t.capacity} seats${t.business_rows ? `, ${t.business_rows} business rows` : ''}`}
    />
  )
}

/* Runs ---------------------------------------------------------------- */

function RunsAdmin() {
  usePageTitle('Admin · Runs')
  const [date, setDate] = useState(todayIso())
  const navigate = useNavigate()
  const runs = useQuery({ queryKey: adminKeys.schedules(date), queryFn: () => api.admin.schedules(date || undefined) })
  return (
    <>
      <PageHeader
        title="Runs"
        action={
          <Button onClick={() => navigate('/admin/runs/new')}>
            <PlusIcon className="size-5" /> New run
          </Button>
        }
      />
      <Field className="mb-4 max-w-xs" label="Service date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      {runs.isPending ? (
        <LoadingList label="Loading runs" />
      ) : runs.isError ? (
        <Alert kind="error">{errorMessage(runs.error)}</Alert>
      ) : runs.data.length === 0 ? (
        <Empty title="No runs on this date" />
      ) : (
        <ul className="space-y-2">
          {[...runs.data].sort((a, b) => (a.depart_at ?? '').localeCompare(b.depart_at ?? '')).map((r) => (
            <li key={r.id}>
              <NavLink
                to={`/admin/runs/${r.id}`}
                className="block rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200 hover:ring-brand-600"
              >
                <span className="font-semibold">{r.train_code}</span> · {hhmm(r.depart_at)} {stationLabel(r.origin)} →{' '}
                {hhmm(r.arrive_at)} {stationLabel(r.destination)}
                <span className="block text-sm text-slate-600">
                  {formatDate(r.service_date)} · {r.stops.length} stops
                </span>
              </NavLink>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

interface StopDraft {
  key: string
  station_id: number | ''
  arrive: string
  depart: string
  fare: string
}

const toTime = (value: string | null) => (value ? value.slice(11, 16) : '')
const toStamp = (date: string, time: string) => (time ? `${date}T${time}:00` : null)

function RunForm() {
  const { id } = useParams()
  const editingId = id ? Number(id) : null
  usePageTitle(editingId ? 'Admin · Edit run' : 'Admin · New run')
  const stations = useQuery({ queryKey: adminKeys.stations, queryFn: api.admin.stations })
  const trains = useQuery({ queryKey: adminKeys.trains, queryFn: api.admin.trains })
  const existing = useQuery({
    queryKey: ['admin', 'schedule', editingId],
    queryFn: () => api.schedule(editingId!),
    enabled: editingId !== null,
  })

  if (stations.isPending || trains.isPending || (editingId !== null && existing.isPending)) {
    return <LoadingList label="Loading" rows={2} />
  }
  if (stations.isError || trains.isError || existing.isError) {
    return <Alert kind="error">{errorMessage(stations.error ?? trains.error ?? existing.error)}</Alert>
  }
  return <RunEditor stations={stations.data} trains={trains.data} existing={existing.data ?? null} />
}

let draftCounter = 0
const draftKey = () => `stop-${draftCounter++}`

function RunEditor({ stations, trains, existing }: { stations: Station[]; trains: Train[]; existing: Schedule | null }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const formId = useId()
  const [trainId, setTrainId] = useState<number | ''>(existing?.train_id ?? trains[0]?.id ?? '')
  const [date, setDate] = useState(existing?.service_date ?? todayIso())
  const [stops, setStops] = useState<StopDraft[]>(() =>
    existing
      ? existing.stops.map((s) => ({
          key: draftKey(),
          station_id: s.station_id,
          arrive: toTime(s.arrive_at),
          depart: toTime(s.depart_at),
          fare: String(Number(s.fare_from_origin)),
        }))
      : [
          { key: draftKey(), station_id: '', arrive: '', depart: '08:00', fare: '0' },
          { key: draftKey(), station_id: '', arrive: '09:00', depart: '', fare: '' },
        ],
  )
  const [confirmDelete, setConfirmDelete] = useState(false)

  const body = useMemo<ScheduleIn>(
    () => ({
      train_id: Number(trainId),
      service_date: date,
      stops: stops.map(
        (s, i): StopIn => ({
          station_id: Number(s.station_id),
          arrive_at: i === 0 ? null : toStamp(date, s.arrive),
          depart_at: i === stops.length - 1 ? null : toStamp(date, s.depart),
          fare_from_origin: i === 0 ? '0' : s.fare || '0',
        }),
      ),
    }),
    [trainId, date, stops],
  )

  const done = () => {
    void qc.invalidateQueries({ queryKey: ['admin', 'schedules'] })
    void qc.invalidateQueries({ queryKey: ['journeys'] })
    navigate('/admin/runs')
  }
  const save = useMutation({
    mutationFn: () => (existing ? api.admin.updateSchedule(existing.id, body) : api.admin.createSchedule(body)),
    onSuccess: () => {
      toast.success('Run saved')
      done()
    },
  })
  const remove = useMutation({
    mutationFn: () => api.admin.deleteSchedule(existing!.id),
    onSuccess: () => {
      toast.success('Run deleted')
      done()
    },
  })

  const patch = (index: number, change: Partial<StopDraft>) =>
    setStops((list) => list.map((s, i) => (i === index ? { ...s, ...change } : s)))

  return (
    <>
      <PageHeader title={existing ? `Edit ${existing.train_code}` : 'New run'} back="/admin/runs" />
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault()
          if (!save.isPending) save.mutate()
        }}
        className="space-y-4"
      >
        {save.isError && <Alert kind="error" title="The server rejected this run">{errorMessage(save.error)}</Alert>}
        <Card className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={`${formId}-train`} className="mb-1 block text-sm font-medium">
              Train
            </label>
            <select
              id={`${formId}-train`}
              value={trainId}
              onChange={(e) => setTrainId(Number(e.target.value))}
              className="tap block w-full rounded-xl border border-slate-500 bg-white px-3"
            >
              {trains.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.code} ({t.capacity} seats)
                </option>
              ))}
            </select>
          </div>
          <Field label="Service date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Card>

        <fieldset className="space-y-3">
          <legend className="mb-2 text-lg font-semibold">Stops in order</legend>
          {stops.map((s, i) => {
            const first = i === 0
            const last = i === stops.length - 1
            return (
              <Card key={s.key}>
                <div className="mb-2 flex items-center justify-between">
                  <p className="font-semibold">Stop {i + 1}</p>
                  {stops.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setStops((list) => list.filter((_, j) => j !== i))}
                      className="tap inline-flex items-center justify-center rounded-xl text-red-700 hover:bg-red-50"
                    >
                      <TrashIcon className="size-5" />
                      <span className="sr-only">Remove stop {i + 1}</span>
                    </button>
                  )}
                </div>
                <div className="grid gap-3 sm:grid-cols-4">
                  <div className="sm:col-span-4">
                    <label htmlFor={`${s.key}-station`} className="mb-1 block text-sm font-medium">
                      Station
                    </label>
                    <select
                      id={`${s.key}-station`}
                      required
                      value={s.station_id}
                      onChange={(e) => patch(i, { station_id: Number(e.target.value) })}
                      className="tap block w-full rounded-xl border border-slate-500 bg-white px-3"
                    >
                      <option value="">Choose a station</option>
                      {stations.map((st) => (
                        <option key={st.id} value={st.id}>
                          {stationLabel(st.name)} ({st.code})
                        </option>
                      ))}
                    </select>
                  </div>
                  {!first && (
                    <Field id={`${s.key}-arrive`} label="Arrives" type="time" required value={s.arrive} onChange={(e) => patch(i, { arrive: e.target.value })} />
                  )}
                  {!last && (
                    <Field id={`${s.key}-depart`} label="Departs" type="time" required value={s.depart} onChange={(e) => patch(i, { depart: e.target.value })} />
                  )}
                  {!first && (
                    <Field
                      id={`${s.key}-fare`}
                      label="Fare from first stop (HKD)"
                      type="number"
                      min={0}
                      step="0.5"
                      inputMode="decimal"
                      required
                      value={s.fare}
                      onChange={(e) => patch(i, { fare: e.target.value })}
                      className="sm:col-span-2"
                    />
                  )}
                </div>
              </Card>
            )
          })}
          <Button
            variant="secondary"
            onClick={() =>
              setStops((list) => {
                const lastStop = list.at(-1)!
                // The old last stop now needs a departure time.
                const updated = list.map((s, i) => (i === list.length - 1 ? { ...s, depart: s.depart || s.arrive } : s))
                return [...updated, { key: draftKey(), station_id: '', arrive: '', depart: '', fare: lastStop.fare }]
              })
            }
          >
            <PlusIcon className="size-5" /> Add stop
          </Button>
        </fieldset>

        <div className="flex flex-wrap gap-2">
          <Button type="submit" busy={save.isPending}>
            Save run
          </Button>
          {existing && (
            <Button variant="danger" onClick={() => setConfirmDelete(true)}>
              Delete run
            </Button>
          )}
        </div>
      </form>

      <Dialog
        open={confirmDelete}
        title="Delete this run?"
        onClose={() => setConfirmDelete(false)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)} autoFocus>
              Keep
            </Button>
            <Button variant="danger" busy={remove.isPending} onClick={() => !remove.isPending && remove.mutate()}>
              Delete
            </Button>
          </>
        }
      >
        {remove.isError ? <Alert kind="error">{errorMessage(remove.error)}</Alert> : <p>Passengers can no longer find it.</p>}
      </Dialog>
    </>
  )
}

/* Tickets -------------------------------------------------------------- */

function TicketsAdmin() {
  usePageTitle('Admin · Tickets')
  const tickets = useQuery({ queryKey: adminKeys.tickets, queryFn: api.admin.tickets })
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const statusId = useId()

  const filtered = (tickets.data ?? []).filter((t) => {
    const text = `${t.booking_ref} ${t.passenger_name} ${t.user_email} ${t.seat_no} ${t.origin} ${t.destination}`.toLowerCase()
    return (!status || t.status === status) && text.includes(query.trim().toLowerCase())
  })

  return (
    <>
      <PageHeader title="Tickets" subtitle={tickets.data ? `${filtered.length} of ${tickets.data.length}` : undefined} />
      <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_auto]">
        <Field label="Search" type="search" placeholder="Reference, name, email, seat" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div>
          <label htmlFor={statusId} className="mb-1 block text-sm font-medium">
            Status
          </label>
          <select
            id={statusId}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="tap block w-full rounded-xl border border-slate-500 bg-white px-3"
          >
            <option value="">All</option>
            <option value="reserved">On hold</option>
            <option value="paid">Paid</option>
            <option value="cancelled">Cancelled</option>
            <option value="used">Checked in</option>
          </select>
        </div>
      </div>
      {tickets.isPending ? (
        <LoadingList label="Loading tickets" />
      ) : tickets.isError ? (
        <Alert kind="error">{errorMessage(tickets.error)}</Alert>
      ) : filtered.length === 0 ? (
        <Empty title="No matching tickets" />
      ) : (
        <ul className="space-y-2">
          {filtered.map((t) => (
            <li key={t.id} className="rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold">{t.booking_ref}</span>
                <StatusChip status={t.status} />
              </div>
              <p className="text-sm">
                {t.passenger_name} · seat {t.seat_no} · {stationLabel(t.origin)} → {stationLabel(t.destination)} · {formatMoney(t.fare)}
              </p>
              <p className="text-xs text-slate-600">
                {t.user_email} · {new Date(t.created_at.replace(' ', 'T')).toLocaleString()}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

const eventWhen = (value: string) => {
  const parsed = new Date(value.includes('T') ? value : value.replace(' ', 'T'))
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString()
}

function AuditAdmin() {
  usePageTitle('Admin · Audit')
  const [ref, setRef] = useState('')
  const [date, setDate] = useState('')
  const bookingRef = ref.trim()
  const events = useQuery({
    queryKey: adminKeys.bookingEvents(bookingRef, date),
    queryFn: () => api.admin.bookingEvents(bookingRef || undefined, date || undefined),
  })
  const rows: BookingEvent[] = events.data ?? []

  return (
    <>
      <PageHeader
        title="Audit"
        subtitle={events.data ? `${rows.length} shown, oldest first` : 'Held, paid, cancelled, hold expired, checked in'}
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        <Field
          label="Booking reference"
          type="search"
          placeholder="RL-…"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={ref}
          onChange={(e) => setRef(e.target.value)}
        />
        <Field label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      {events.isPending ? (
        <LoadingList label="Loading audit events" />
      ) : events.isError ? (
        <Alert kind="error">{errorMessage(events.error)}</Alert>
      ) : rows.length === 0 ? (
        <Empty title="No events" />
      ) : (
        <ul className="space-y-2">
          {rows.map((event) => (
            <li key={event.id} className="rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold">{event.booking_ref}</span>
                <StatusChip status={event.event} />
              </div>
              <p className="text-sm">{event.detail}</p>
              <p className="text-xs text-slate-600">
                {event.actor_email ?? 'Automatic'} · {eventWhen(event.created_at)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
