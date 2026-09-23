import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { NavLink } from 'react-router'
import { api } from '@/lib/api/endpoints'
import { errorMessage } from '@/lib/api/client'
import type { AnalyticsRun, AnalyticsSegment } from '@/lib/api/types'
import { addDays, formatDate, formatMoney, todayIso } from '@/lib/format'
import { usePageTitle } from '@/lib/hooks'
import { Alert, Button, Card, Empty, Field, LoadingList, PageHeader, SectionTitle, StatusChip } from '@/components/ui'

const loadText = new Intl.NumberFormat('en-HK', { maximumFractionDigits: 1 })

function loadLabel(value: string): string {
  return `${loadText.format(Number(value) * 100)}%`
}

function soldLabel(count: number): string {
  return count === 1 ? '1 seat sold' : `${count} seats sold`
}

export function AnalyticsPage() {
  usePageTitle('Admin · Analytics')
  const [fromDate, setFromDate] = useState(todayIso())
  const [toDate, setToDate] = useState(addDays(todayIso(), 6))
  const reversed = fromDate > toDate

  const report = useQuery({
    queryKey: ['admin', 'analytics', fromDate, toDate],
    queryFn: () => api.admin.analytics(fromDate, toDate),
    enabled: !reversed,
  })

  const summary = report.data?.summary
  const maxRevenue = Math.max(0, ...(report.data?.revenue_by_day.map((day) => Number(day.revenue)) ?? []))

  return (
    <>
      <PageHeader
        title="Analytics"
        subtitle="Paid and checked-in tickets on trains running in these dates. A ticket counts as a seat sold on every hop the passenger rides. Load factor is the busiest hop."
      />

      <div className="mb-3 grid gap-3 sm:grid-cols-2">
        <Field label="From" type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
        <Field label="To" type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} />
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            const start = todayIso()
            setFromDate(start)
            setToDate(addDays(start, 6))
          }}
        >
          Next 7 days
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            const start = todayIso()
            setFromDate(start)
            setToDate(start)
          }}
        >
          Today
        </Button>
      </div>

      {reversed ? (
        <Alert kind="error">The start date has to be on or before the end date.</Alert>
      ) : report.isPending ? (
        <LoadingList label="Loading analytics" />
      ) : report.isError ? (
        <Alert kind="error">{errorMessage(report.error)}</Alert>
      ) : summary ? (
        <div className="space-y-6">
          <section aria-label="Summary">
            <div className="grid grid-cols-2 gap-2">
              <Card>
                <p className="text-sm text-slate-600">Revenue</p>
                <p className="mt-1 text-xl font-bold tabular-nums">{formatMoney(summary.revenue)}</p>
              </Card>
              <Card>
                <p className="text-sm text-slate-600">Seats sold</p>
                <p className="mt-1 text-xl font-bold tabular-nums">{summary.seats_sold}</p>
              </Card>
              <Card>
                <p className="text-sm text-slate-600">Load factor</p>
                <p className="mt-1 text-xl font-bold tabular-nums">{loadLabel(summary.load_factor)}</p>
              </Card>
              <Card>
                <p className="text-sm text-slate-600">Runs</p>
                <p className="mt-1 text-xl font-bold tabular-nums">{summary.run_count}</p>
              </Card>
            </div>
            <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {summary.tickets_by_status.map((row) => (
                <li key={row.status} className="rounded-xl bg-white px-3 py-2 ring-1 ring-slate-200">
                  <StatusChip status={row.status} />
                  <p className="mt-1 text-lg font-semibold tabular-nums">{row.count}</p>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="revenue-heading">
            <SectionTitle id="revenue-heading">Revenue by day</SectionTitle>
            <Card>
              <ul className="space-y-3" aria-label="Revenue by service date">
                {report.data.revenue_by_day.map((day) => (
                  <li key={day.service_date}>
                    <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                      <span>{formatDate(day.service_date)}</span>
                      <span className="font-semibold tabular-nums">{formatMoney(day.revenue)}</span>
                    </div>
                    <Meter value={Number(day.revenue)} max={maxRevenue} />
                    <p className="mt-1 text-xs text-slate-600">{soldLabel(day.seats_sold)}</p>
                  </li>
                ))}
              </ul>
            </Card>
          </section>

          <section aria-labelledby="runs-heading">
            <SectionTitle id="runs-heading">Runs</SectionTitle>
            {report.data.runs.length === 0 ? (
              <Empty title="No trains in this range" />
            ) : (
              <ul className="space-y-3">
                {report.data.runs.map((run) => (
                  <RunCard key={run.schedule_id} run={run} />
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="pairs-heading">
            <SectionTitle id="pairs-heading">Revenue by journey</SectionTitle>
            {report.data.revenue_by_station_pair.length === 0 ? (
              <Empty title="No paid tickets in this range" />
            ) : (
              <ul className="space-y-2">
                {report.data.revenue_by_station_pair.map((pair) => (
                  <li
                    key={`${pair.origin_code}-${pair.destination_code}`}
                    className="rounded-xl bg-white px-4 py-3 ring-1 ring-slate-200"
                  >
                    <p className="font-medium">{pair.origin}</p>
                    <p className="text-sm text-slate-600">to {pair.destination}</p>
                    <p className="mt-1 text-sm tabular-nums">
                      {pair.tickets} {pair.tickets === 1 ? 'ticket' : 'tickets'} · {formatMoney(pair.revenue)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : null}
    </>
  )
}

function RunCard({ run }: { run: AnalyticsRun }) {
  return (
    <Card as="li">
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-semibold">{run.train_code}</p>
        <p className="text-sm font-semibold tabular-nums">{loadLabel(run.load_factor)} full</p>
      </div>
      <p className="text-sm text-slate-600">
        {formatDate(run.service_date)} · {run.origin} → {run.destination}
      </p>
      <p className="mt-1 text-sm">
        {soldLabel(run.seats_sold)} · {run.capacity} seats on the train
      </p>
      <ul className="mt-3 space-y-3">
        {run.segments.map((segment) => (
          <SegmentRow key={`${segment.origin_code}-${segment.destination_code}`} segment={segment} run={run} />
        ))}
      </ul>
      <NavLink
        to={`/admin/runs/${run.schedule_id}`}
        className="tap mt-2 inline-flex items-center font-medium text-brand-800"
      >
        Edit run
      </NavLink>
    </Card>
  )
}

function SegmentRow({ segment, run }: { segment: AnalyticsSegment; run: AnalyticsRun }) {
  const busiest =
    segment.seats_sold > 0 &&
    segment.origin_code === run.fullest_segment.origin_code &&
    segment.destination_code === run.fullest_segment.destination_code
  return (
    <li>
      <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
        <span>
          {segment.origin} → {segment.destination}
          {busiest && <span className="ml-2 text-xs font-semibold text-brand-800">Busiest</span>}
        </span>
        <span className="shrink-0 tabular-nums">
          {segment.seats_sold}/{run.capacity}
        </span>
      </div>
      <Meter value={Number(segment.load_factor)} max={1} />
    </li>
  )
}

function Meter({ value, max }: { value: number; max: number }) {
  const width = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return (
    <div className="h-2 overflow-hidden rounded-full bg-slate-200" aria-hidden="true">
      <div className="h-full rounded-full bg-brand-700" style={{ width: `${width}%` }} />
    </div>
  )
}
