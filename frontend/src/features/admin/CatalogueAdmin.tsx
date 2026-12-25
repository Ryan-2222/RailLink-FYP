import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent, type ReactNode } from 'react'
import { api } from '@/lib/api/endpoints'
import { errorMessage } from '@/lib/api/client'
import type { Station, Train } from '@/lib/api/types'
import { stationLabel } from '@/lib/stations'
import { usePageTitle } from '@/lib/hooks'
import { toast } from '@/lib/toast'
import { PlusIcon, TrashIcon } from '@/components/icons'
import {
  Alert,
  Button,
  TABLE_FRAME,
  cx,
  Dialog,
  Empty,
  Field,
  LoadingList,
  PageHeader,
} from '@/components/ui'
import { adminKeys, invalidateTimetable } from './adminData'

interface Column<T> {
  key: keyof T & string
  label: string
  type?: 'text' | 'number'
  /** Column heading in the table, when the form label is too long for one. */
  heading?: string
  render?: (item: T) => ReactNode
}

interface CatalogueEdit<T> {
  id: number | null
  values: Omit<T, 'id'>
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
  const [editing, setEditing] = useState<CatalogueEdit<T> | null>(null)
  const [deleting, setDeleting] = useState<T | null>(null)

  const refresh = () => {
    void qc.invalidateQueries({ queryKey })
    if (queryKey === adminKeys.stations) void qc.invalidateQueries({ queryKey: ['stations'] })
    invalidateTimetable(qc)
  }

  const save = useMutation({
    mutationFn: ({ id, values }: CatalogueEdit<T>) => {
      if (id === null) return create(values)
      return update(id, values)
    },
    onSuccess: () => {
      setEditing(null)
      toast.success(`${noun} saved`)
      refresh()
    },
  })
  const del = useMutation({
    mutationFn: (id: number) => remove(id),
    onSuccess: () => {
      setDeleting(null)
      toast.success(`${noun} deleted`)
      refresh()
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
                    <td
                      key={c.key}
                      className={cx(
                        c.type === 'number' && 'text-right tabular-nums',
                        i === 0 && 'font-semibold',
                      )}
                    >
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
            <Button
              variant="danger"
              busy={del.isPending}
              onClick={() => deleting && !del.isPending && del.mutate(deleting.id)}
            >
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

export function StationsAdmin() {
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

export function TrainsAdmin() {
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
        {
          key: 'business_rows',
          label: 'Business rows (2+1, at the front)',
          heading: 'Business rows',
          type: 'number',
        },
      ]}
      blank={{ code: '', capacity: 16, business_rows: 0 }}
      describe={(t) =>
        `${t.code} · ${t.capacity} seats${t.business_rows ? `, ${t.business_rows} business rows` : ''}`
      }
    />
  )
}
