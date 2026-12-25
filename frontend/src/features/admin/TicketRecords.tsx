import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { api } from '@/lib/api/endpoints'
import { errorMessage } from '@/lib/api/client'
import type { BookingEvent } from '@/lib/api/types'
import { formatMoney } from '@/lib/format'
import { parseServerInstant } from '@/lib/holds'
import { stationLabel } from '@/lib/stations'
import { usePageTitle } from '@/lib/hooks'
import {
  Alert,
  TABLE_FRAME,
  Empty,
  Field,
  LoadingList,
  PageHeader,
  SelectField,
  StatusChip,
} from '@/components/ui'
import { adminKeys } from './adminData'

export function TicketsAdmin() {
  usePageTitle('Admin · Tickets')
  const tickets = useQuery({ queryKey: adminKeys.tickets, queryFn: api.admin.tickets })
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const statusId = useId()

  const filtered = (tickets.data ?? []).filter((t) => {
    const text =
      `${t.booking_ref} ${t.passenger_name} ${t.user_email} ${t.seat_no} ${t.origin} ${t.destination}`.toLowerCase()
    return (!status || t.status === status) && text.includes(query.trim().toLowerCase())
  })

  return (
    <>
      <PageHeader
        title="Tickets"
        subtitle={tickets.data ? `${filtered.length} of ${tickets.data.length}` : undefined}
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-[minmax(0,28rem)_12rem]">
        <Field
          label="Search"
          type="search"
          placeholder="Reference, name, email, seat"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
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

export function AuditAdmin() {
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
        subtitle={
          events.data
            ? `${rows.length} shown, oldest first`
            : 'Held, paid, cancelled, hold expired, checked in'
        }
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
