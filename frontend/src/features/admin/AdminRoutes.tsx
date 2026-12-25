import { Navigate, NavLink, Route, Routes } from 'react-router'
import { cx } from '@/components/ui'
import { AnalyticsPage } from './AnalyticsPage'
import { StationsAdmin, TrainsAdmin } from './CatalogueAdmin'
import { GatePage } from './GatePage'
import { RunForm, RunsAdmin } from './RunsAdmin'
import { AuditAdmin, TicketsAdmin } from './TicketRecords'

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
        <p
          aria-hidden="true"
          className="hidden px-3 pt-1 pb-2 text-xs font-semibold tracking-wide text-slate-600 uppercase lg:block"
        >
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
