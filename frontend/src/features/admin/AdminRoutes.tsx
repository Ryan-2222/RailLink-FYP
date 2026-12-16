import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Navigate, NavLink, Route, Routes, useNavigate, useParams } from 'react-router'
import { api } from '@/lib/api/endpoints'
import { errorMessage } from '@/lib/api/client'
import type { BookingEvent, Schedule, ScheduleIn, Station, StopIn, Train } from '@/lib/api/types'
import { formatDate, formatMoney, hhmm, todayIso } from '@/lib/format'
import { parseServerInstant } from '@/lib/holds'
import { stationLabel } from '@/lib/stations'
import { usePageTitle } from '@/lib/hooks'
import { toast } from '@/lib/toast'
import { PlusIcon, TrashIcon } from '@/components/icons'
import { Alert, Button, Card, cx, Dialog, Empty, Field, LoadingList, PageHeader, SelectField, StatusChip } from '@/components/ui'

const TABLE_FRAME = 'overflow-x-auto rounded-lg border border-slate-200 bg-white'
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
    <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:items-start lg:gap-6">
      <nav
        aria-label="Admin sections"
        className="-mx-4 mb-4 overflow-x-auto px-4 lg:sticky lg:top-24 lg:mx-0 lg:mb-0 lg:overflow-visible lg:rounded-lg lg:border lg:border-slate-200 lg:bg-white lg:p-2"
      >
        <p aria-hidden="true" className="hidden px-3 pt-1 pb-2 text-xs font-semibold tracking-wide text-slate-600 uppercase lg:block">
          Operations
        </p>
        <ul className="flex gap-2 lg:flex-col lg:gap-0.5">
          {sections.map((s) => (
            <li key={s.to}>
              <NavLink
                to={`/admin/${s.to}`}
                className={({ isActive }) =>
                  cx(
                    'tap inline-flex items-center rounded-full px-4 font-medium ring-1 lg:flex lg:min-h-10 lg:rounded-md lg:px-3 lg:ring-0',
                    isActive
                      ? 'bg-brand-700 text-white ring-brand-700 lg:bg-brand-50 lg:font-semibold lg:text-brand-900'
                      : 'bg-white text-slate-800 ring-slate-400 lg:hover:bg-slate-100',
                  )
                }
              >
                {s.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0">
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
      </div>
    </div>
  )
}

/* Stations and trains share one editable-list pattern ------------------- */

interface Column<T> {
  key: keyof T & string
  label: string
  type?: 'text' | 'number'
  /** Column heading in the table, when the form label is too long for one. */
  heading?: string
  render?: (item: T) => ReactNode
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
      if (queryKey === adminKeys.trains) {
        void qc.invalidateQueries({ queryKey: ['journeys'] })
        void qc.invalidateQueries({ queryKey: ['schedule'] })
        void qc.invalidateQueries({ queryKey: ['seats'] })
        void qc.invalidateQueries({ queryKey: ['admin', 'schedules'] })
        void qc.invalidateQueries({ queryKey: ['admin', 'schedule'] })
      } else {
        void qc.invalidateQueries({ queryKey: ['stations'] })
      }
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
    if (!editing || save.isPending) return
    const values = { ...editing.values } as Record<string, unknown>
    for (const c of columns) {
      if (c.type === 'number') values[c.key] = Number(values[c.key])
    }
    save.mutate({ id: editing.id, values: values as Omit<T, 'id'> })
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
        <div className={TABLE_FRAME}>
          <table className="data-table">
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.key} scope="col" className={c.type === 'number' ? 'text-right' : undefined}>
                    {c.heading ?? c.label}
                  </th>
                ))}
                <th scope="col" className="text-right">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((item) => (
                <tr key={item.id}>
                  {columns.map((c, i) => (
                    <td key={c.key} className={cx(c.type === 'number' && 'text-right tabular-nums', i === 0 && 'font-semibold')}>
                      {c.render ? c.render(item) : String(item[c.key])}
                    </td>
                  ))}
                  <td>
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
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
                        className="inline-flex size-11 items-center justify-center rounded-lg text-red-700 hover:bg-red-50 pointer-fine:size-9"
                      >
                        <TrashIcon className="size-5" />
                        <span className="sr-only">Delete {describe(item)}</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
                    values: { ...editing.values, [c.key]: e.target.value },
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
        { key: 'name', label: 'Name', render: (s) => stationLabel(s.name) },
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
        { key: 'business_rows', label: 'Business rows (2+1, at the front)', heading: 'Business rows', type: 'number' },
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
        <div className={TABLE_FRAME}>
          <table className="data-table stack">
            <thead>
              <tr>
                <th scope="col">Train</th>
                <th scope="col">Departs</th>
                <th scope="col">First stop</th>
                <th scope="col">Arrives</th>
                <th scope="col">Last stop</th>
                <th scope="col" className="text-right">
                  Stops
                </th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {[...runs.data].sort((a, b) => (a.depart_at ?? '').localeCompare(b.depart_at ?? '')).map((r) => (
                <tr key={r.id}>
                  <td data-label="Train" className="font-semibold">
                    {r.train_code}
                  </td>
                  <td data-label="Departs" className="tabular-nums">
                    {hhmm(r.depart_at)}
                  </td>
                  <td data-label="First stop">{stationLabel(r.origin)}</td>
                  <td data-label="Arrives" className="tabular-nums">
                    {hhmm(r.arrive_at)}
                  </td>
                  <td data-label="Last stop">{stationLabel(r.destination)}</td>
                  <td data-label="Stops" className="tabular-nums md:text-right">
                    {r.stops.length}
                  </td>
                  <td className="md:text-right">
                    <NavLink to={`/admin/runs/${r.id}`} className="tap inline-flex items-center font-semibold text-brand-800 underline-offset-2 hover:underline pointer-fine:min-h-9">
                      Edit
                      <span className="sr-only">
                        {' '}
                        {r.train_code}, {formatDate(r.service_date)} {hhmm(r.depart_at)}
                      </span>
                    </NavLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
  return (
    <RunEditor
      key={existing.data ? `${existing.data.id}-${existing.data.stops.length}` : 'new'}
      stations={stations.data}
      trains={trains.data}
      existing={existing.data ?? null}
    />
  )
}

const STOP_GRID = 'md:grid-cols-[2rem_minmax(0,1fr)_8.5rem_8.5rem_minmax(0,14rem)_2.75rem] md:gap-x-3'
const STOP_INPUT = 'tap block w-full rounded-lg border border-slate-500 bg-white px-3 py-2 text-base text-slate-900'

function StopCell({
  label,
  stop,
  id,
  className,
  children,
}: {
  label: string
  stop: number
  id: string
  className?: string
  children: ReactNode
}) {
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-slate-800 md:sr-only">
        <span className="sr-only">Stop {stop} </span>
        {label}
      </label>
      {children}
    </div>
  )
}

/** Keeps the columns lined up where a stop has no such value: no arrival at the first stop, no departure at the last. */
function NoValue() {
  return (
    <span aria-hidden="true" className="hidden text-slate-400 md:block">
      –
    </span>
  )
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
    if (existing) {
      void qc.invalidateQueries({ queryKey: ['admin', 'schedule', existing.id] })
      void qc.invalidateQueries({ queryKey: ['schedule', existing.id] })
    }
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
        <Card className="grid gap-3 sm:grid-cols-2 lg:max-w-3xl">
          <SelectField label="Train" id={`${formId}-train`} value={trainId} onChange={(e) => setTrainId(Number(e.target.value))}>
            {trains.map((t) => (
              <option key={t.id} value={t.id}>
                {t.code} ({t.capacity} seats)
              </option>
            ))}
          </SelectField>
          <Field label="Service date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Card>

        <fieldset>
          <legend className="mb-2 text-lg font-semibold">Stops in order</legend>
          {/* One row per stop. From the tablet width up the column header names the inputs and each input keeps its own label for screen readers. */}
          <div className="rounded-lg border border-slate-200 bg-white">
            <div aria-hidden="true" className={cx('hidden border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold tracking-wide text-slate-600 uppercase md:grid', STOP_GRID)}>
              <span>#</span>
              <span>Station</span>
              <span>Arrives</span>
              <span>Departs</span>
              <span>Fare from first stop (HKD)</span>
              <span />
            </div>
            <ol className="divide-y divide-slate-200">
              {stops.map((s, i) => {
                const first = i === 0
                const last = i === stops.length - 1
                return (
                  <li key={s.key} className={cx('grid grid-cols-2 gap-3 px-4 py-3 md:items-center', STOP_GRID)}>
                    <p className="col-span-2 font-semibold md:col-span-1 md:font-medium md:text-slate-600 md:tabular-nums">
                      <span className="md:hidden">Stop </span>
                      {i + 1}
                    </p>
                    <StopCell label="Station" stop={i + 1} id={`${s.key}-station`} className="col-span-2 md:col-span-1">
                      <select
                        id={`${s.key}-station`}
                        required
                        value={s.station_id}
                        onChange={(e) => patch(i, { station_id: Number(e.target.value) })}
                        className={STOP_INPUT}
                      >
                        <option value="">Choose a station</option>
                        {stations.map((st) => (
                          <option key={st.id} value={st.id}>
                            {stationLabel(st.name)} ({st.code})
                          </option>
                        ))}
                      </select>
                    </StopCell>
                    {first ? (
                      <NoValue />
                    ) : (
                      <StopCell label="Arrives" stop={i + 1} id={`${s.key}-arrive`}>
                        <input
                          id={`${s.key}-arrive`}
                          type="time"
                          required
                          value={s.arrive}
                          onChange={(e) => patch(i, { arrive: e.target.value })}
                          className={STOP_INPUT}
                        />
                      </StopCell>
                    )}
                    {last ? (
                      <NoValue />
                    ) : (
                      <StopCell label="Departs" stop={i + 1} id={`${s.key}-depart`}>
                        <input
                          id={`${s.key}-depart`}
                          type="time"
                          required
                          value={s.depart}
                          onChange={(e) => patch(i, { depart: e.target.value })}
                          className={STOP_INPUT}
                        />
                      </StopCell>
                    )}
                    {first ? (
                      <NoValue />
                    ) : (
                      <StopCell label="Fare from first stop (HKD)" stop={i + 1} id={`${s.key}-fare`} className="col-span-2 md:col-span-1">
                        <input
                          id={`${s.key}-fare`}
                          type="number"
                          min={0}
                          step="0.5"
                          inputMode="decimal"
                          required
                          value={s.fare}
                          onChange={(e) => patch(i, { fare: e.target.value })}
                          className={STOP_INPUT}
                        />
                      </StopCell>
                    )}
                    <div className="col-span-2 flex justify-end md:col-span-1">
                      {stops.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setStops((list) => list.filter((_, j) => j !== i))}
                          className="inline-flex size-11 items-center justify-center rounded-lg text-red-700 hover:bg-red-50 pointer-fine:size-9"
                        >
                          <TrashIcon className="size-5" />
                          <span className="sr-only">Remove stop {i + 1}</span>
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ol>
          </div>
          <Button
            className="mt-3"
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
      <div className="mb-4 grid gap-3 sm:grid-cols-[minmax(0,28rem)_12rem]">
        <Field label="Search" type="search" placeholder="Reference, name, email, seat" value={query} onChange={(e) => setQuery(e.target.value)} />
        <SelectField label="Status" id={statusId} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All</option>
          <option value="reserved">On hold</option>
          <option value="paid">Paid</option>
          <option value="cancelled">Cancelled</option>
          <option value="used">Checked in</option>
        </SelectField>
      </div>
      {tickets.isPending ? (
        <LoadingList label="Loading tickets" />
      ) : tickets.isError ? (
        <Alert kind="error">{errorMessage(tickets.error)}</Alert>
      ) : filtered.length === 0 ? (
        <Empty title="No matching tickets" />
      ) : (
        <div className={TABLE_FRAME}>
          <table className="data-table stack">
            <thead>
              <tr>
                <th scope="col">Reference</th>
                <th scope="col">Passenger</th>
                <th scope="col">Seat</th>
                <th scope="col">Journey</th>
                <th scope="col" className="text-right">
                  Fare
                </th>
                <th scope="col">Status</th>
                <th scope="col">Account</th>
                <th scope="col">Booked</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((t) => (
                <tr key={t.id}>
                  <td data-label="Reference" className="font-mono font-semibold whitespace-nowrap">
                    {t.booking_ref}
                  </td>
                  <td data-label="Passenger">{t.passenger_name}</td>
                  <td data-label="Seat">{t.seat_no}</td>
                  <td data-label="Journey">
                    {stationLabel(t.origin)} → {stationLabel(t.destination)}
                  </td>
                  <td data-label="Fare" className="tabular-nums md:text-right">
                    {formatMoney(t.fare)}
                  </td>
                  <td data-label="Status">
                    <StatusChip status={t.status} />
                  </td>
                  <td data-label="Account" className="break-all text-slate-600">
                    {t.user_email}
                  </td>
                  <td data-label="Booked" className="text-slate-600 md:whitespace-nowrap">
                    {eventWhen(t.created_at)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

const eventWhen = (value: string) => {
  const ms = parseServerInstant(value.includes('T') ? value : value.replace(' ', 'T'))
  return Number.isNaN(ms) ? value : new Date(ms).toLocaleString()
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
      <div className="mb-4 grid gap-3 sm:grid-cols-[minmax(0,20rem)_12rem]">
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
        <div className={TABLE_FRAME}>
          <table className="data-table stack">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Reference</th>
                <th scope="col">Event</th>
                <th scope="col">Detail</th>
                <th scope="col">Actor</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((event) => (
                <tr key={event.id}>
                  <td data-label="When" className="text-slate-600 md:whitespace-nowrap">
                    {eventWhen(event.created_at)}
                  </td>
                  <td data-label="Reference" className="font-mono font-semibold whitespace-nowrap">
                    {event.booking_ref}
                  </td>
                  <td data-label="Event">
                    <StatusChip status={event.event} />
                  </td>
                  <td data-label="Detail">{event.detail}</td>
                  <td data-label="Actor" className="break-all text-slate-600">
                    {event.actor_email ?? 'Automatic'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
