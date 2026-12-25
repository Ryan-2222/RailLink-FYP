import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useMemo, useState, type ReactNode } from 'react'
import { NavLink, useNavigate, useParams } from 'react-router'
import { api } from '@/lib/api/endpoints'
import { errorMessage } from '@/lib/api/client'
import type { Schedule, ScheduleIn, Station, StopIn, Train } from '@/lib/api/types'
import { formatDate, hhmm, todayIso } from '@/lib/format'
import { stationLabel } from '@/lib/stations'
import { usePageTitle } from '@/lib/hooks'
import { toast } from '@/lib/toast'
import { PlusIcon, TrashIcon } from '@/components/icons'
import {
  Alert,
  Button,
  Card,
  TABLE_FRAME,
  cx,
  Dialog,
  Empty,
  Field,
  LoadingList,
  PageHeader,
  SelectField,
} from '@/components/ui'
import { adminKeys, invalidateTimetable } from './adminData'

export function RunsAdmin() {
  usePageTitle('Admin · Runs')
  const [date, setDate] = useState(todayIso())
  const navigate = useNavigate()
  const runs = useQuery({
    queryKey: adminKeys.schedules(date),
    queryFn: () => api.admin.schedules(date || undefined),
  })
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
      <Field
        className="mb-4 max-w-xs"
        label="Service date"
        type="date"
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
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
              {[...runs.data]
                .sort((a, b) => (a.depart_at ?? '').localeCompare(b.depart_at ?? ''))
                .map((r) => (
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
                      <NavLink
                        to={`/admin/runs/${r.id}`}
                        className="tap inline-flex items-center font-semibold text-brand-800 underline-offset-2 hover:underline pointer-fine:min-h-9"
                      >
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

export function RunForm() {
  const { id } = useParams()
  const editingId = id ? Number(id) : null
  usePageTitle(editingId ? 'Admin · Edit run' : 'Admin · New run')
  const stations = useQuery({ queryKey: adminKeys.stations, queryFn: api.admin.stations })
  const trains = useQuery({ queryKey: adminKeys.trains, queryFn: api.admin.trains })
  const existing = useQuery({
    queryKey: adminKeys.schedule(editingId),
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
const STOP_INPUT =
  'tap block w-full rounded-lg border border-slate-500 bg-white px-3 py-2 text-base text-slate-900'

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

function RunEditor({
  stations,
  trains,
  existing,
}: {
  stations: Station[]
  trains: Train[]
  existing: Schedule | null
}) {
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
    invalidateTimetable(qc)
    navigate('/admin/runs')
  }
  const save = useMutation({
    mutationFn: () =>
      existing ? api.admin.updateSchedule(existing.id, body) : api.admin.createSchedule(body),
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
        {save.isError && (
          <Alert kind="error" title="The server rejected this run">
            {errorMessage(save.error)}
          </Alert>
        )}
        <Card className="grid gap-3 sm:grid-cols-2 lg:max-w-3xl">
          <SelectField
            label="Train"
            id={`${formId}-train`}
            value={trainId}
            onChange={(e) => setTrainId(Number(e.target.value))}
          >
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
            <div
              aria-hidden="true"
              className={cx(
                'hidden border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs font-semibold tracking-wide text-slate-600 uppercase md:grid',
                STOP_GRID,
              )}
            >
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
                  <li
                    key={s.key}
                    className={cx('grid grid-cols-2 gap-3 px-4 py-3 md:items-center', STOP_GRID)}
                  >
                    <p className="col-span-2 font-semibold md:col-span-1 md:font-medium md:text-slate-600 md:tabular-nums">
                      <span className="md:hidden">Stop </span>
                      {i + 1}
                    </p>
                    <StopCell
                      label="Station"
                      stop={i + 1}
                      id={`${s.key}-station`}
                      className="col-span-2 md:col-span-1"
                    >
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
                      <StopCell
                        label="Fare from first stop (HKD)"
                        stop={i + 1}
                        id={`${s.key}-fare`}
                        className="col-span-2 md:col-span-1"
                      >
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
                const updated = list.map((s, i) =>
                  i === list.length - 1 ? { ...s, depart: s.depart || s.arrive } : s,
                )
                return [
                  ...updated,
                  { key: draftKey(), station_id: '', arrive: '', depart: '', fare: lastStop.fare },
                ]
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
            <Button
              variant="danger"
              busy={remove.isPending}
              onClick={() => !remove.isPending && remove.mutate()}
            >
              Delete
            </Button>
          </>
        }
      >
        {remove.isError ? (
          <Alert kind="error">{errorMessage(remove.error)}</Alert>
        ) : (
          <p>Passengers can no longer find it.</p>
        )}
      </Dialog>
    </>
  )
}
