import {
  forwardRef,
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react'
import { Link, useNavigate } from 'react-router'
import { ChevronLeftIcon } from './icons'

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')

/** Content width shared by the top bar, the banners under it, and the page. */
export const SHELL_WIDTH = 'mx-auto w-full max-w-[90rem] px-4 md:px-6'

/* Button ------------------------------------------------------------- */

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost'

const variants: Record<Variant, string> = {
  primary: 'bg-brand-700 text-white hover:bg-brand-800 disabled:bg-slate-400',
  secondary: 'bg-white text-brand-800 ring-1 ring-inset ring-slate-400 hover:bg-slate-50 disabled:text-slate-500',
  danger: 'bg-white text-red-700 ring-1 ring-inset ring-red-600 hover:bg-red-50 disabled:text-slate-500 disabled:ring-slate-300',
  ghost: 'text-brand-800 hover:bg-brand-50 disabled:text-slate-500',
}

/** 36px on a fine pointer, 44px wherever a finger might press it. */
const compact = 'min-h-11 px-3 py-1.5 text-sm pointer-fine:min-h-9'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  /** `sm` is for dense desktop rows. It stays 44px tall on touch screens. */
  size?: 'md' | 'sm'
  busy?: boolean
  block?: boolean
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', busy = false, block = false, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      // aria-disabled keeps the button focusable and announced while busy.
      aria-disabled={disabled || busy || undefined}
      aria-busy={busy || undefined}
      disabled={disabled}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors',
        size === 'sm' ? compact : 'tap px-4 py-2.5 text-base',
        'disabled:cursor-not-allowed aria-busy:cursor-progress',
        variants[variant],
        block && 'w-full',
        className,
      )}
      {...rest}
      onClick={busy ? (event) => event.preventDefault() : rest.onClick}
    >
      {busy && <Spinner />}
      {children}
    </button>
  )
})

function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cx('size-5 motion-safe:animate-spin', className)}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeOpacity="0.3" strokeWidth="3" />
      <path d="M22 12a10 10 0 0 0-10-10" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

/* Layout -------------------------------------------------------------- */

export function PageHeader({
  title,
  subtitle,
  back,
  action,
}: {
  title: string
  subtitle?: ReactNode
  back?: string | true
  action?: ReactNode
}) {
  const navigate = useNavigate()
  return (
    <header className="mb-4 flex items-start gap-2 lg:mb-5">
      {back &&
        (typeof back === 'string' ? (
          <Link to={back} className="tap -ml-2 inline-flex items-center justify-center rounded-full text-slate-700 hover:bg-slate-200">
            <ChevronLeftIcon />
            <span className="sr-only">Back</span>
          </Link>
        ) : (
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="tap -ml-2 inline-flex items-center justify-center rounded-full text-slate-700 hover:bg-slate-200"
          >
            <ChevronLeftIcon />
            <span className="sr-only">Back</span>
          </button>
        ))}
      <div className="min-w-0 flex-1 pt-1.5">
        <h1 id="page-title" tabIndex={-1} className="text-2xl font-bold tracking-tight text-slate-900 focus:outline-none lg:text-[1.75rem]">
          {title}
        </h1>
        {subtitle && <div className="mt-1 text-sm text-slate-600">{subtitle}</div>}
      </div>
      {action}
    </header>
  )
}

export function Card({ className, children, as: As = 'div' }: { className?: string; children: ReactNode; as?: 'div' | 'section' | 'li' | 'article' }) {
  return <As className={cx('rounded-lg border border-slate-200 bg-white p-4', className)}>{children}</As>
}

/** A titled surface: a header bar with an optional action, then the content. */
export function Panel({
  title,
  titleId,
  subtitle,
  action,
  className,
  bodyClassName,
  children,
  as: As = 'section',
}: {
  title: ReactNode
  titleId?: string
  subtitle?: ReactNode
  action?: ReactNode
  className?: string
  bodyClassName?: string
  children: ReactNode
  as?: 'section' | 'div' | 'aside'
}) {
  const autoId = useId()
  const headingId = titleId ?? autoId
  return (
    <As aria-labelledby={headingId} className={cx('rounded-lg border border-slate-200 bg-white', className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-200 px-4 py-3">
        <div className="min-w-0">
          <h2 id={headingId} className="text-base font-semibold text-slate-900">
            {title}
          </h2>
          {subtitle && <p className="text-sm text-slate-600">{subtitle}</p>}
        </div>
        {action}
      </div>
      <div className={bodyClassName ?? 'p-4'}>{children}</div>
    </As>
  )
}

export function SectionTitle({ id, children, action }: { id?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h2 id={id} className="text-lg font-semibold text-slate-900">
        {children}
      </h2>
      {action}
    </div>
  )
}

/* Feedback ------------------------------------------------------------ */

const alertStyles = {
  error: 'bg-red-50 text-red-800 ring-red-300',
  info: 'bg-sky-50 text-sky-900 ring-sky-300',
  warning: 'bg-amber-50 text-amber-900 ring-amber-300',
  success: 'bg-green-50 text-green-900 ring-green-300',
}

export function Alert({
  kind = 'info',
  title,
  children,
  action,
}: {
  kind?: keyof typeof alertStyles
  title?: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <div
      role={kind === 'error' ? 'alert' : 'status'}
      className={cx('rounded-lg px-4 py-3 text-sm ring-1 ring-inset', alertStyles[kind])}
    >
      {title && <p className="font-semibold">{title}</p>}
      {children && <div className={title ? 'mt-0.5' : ''}>{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-lg border-2 border-dashed border-slate-300 bg-white/60 px-6 py-10 text-center">
      <p className="font-semibold text-slate-800">{title}</p>
      {children && <div className="mt-1 text-sm text-slate-600">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cx('rounded-lg bg-slate-200 motion-safe:animate-pulse', className)} />
}

export function LoadingList({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      <div className="space-y-3">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
    </div>
  )
}

const chipStyles: Record<string, string> = {
  paid: 'bg-green-100 text-green-900',
  reserved: 'bg-amber-100 text-amber-900',
  held: 'bg-amber-100 text-amber-900',
  cancelled: 'bg-slate-200 text-slate-700',
  hold_expired: 'bg-slate-200 text-slate-700',
  used: 'bg-sky-100 text-sky-900',
  checked_in: 'bg-sky-100 text-sky-900',
  duplicate_refunded: 'bg-sky-100 text-sky-900',
  mixed: 'bg-sky-100 text-sky-900',
}

const chipLabels: Record<string, string> = {
  paid: 'Paid',
  reserved: 'On hold',
  held: 'Held',
  cancelled: 'Cancelled',
  hold_expired: 'Hold expired',
  used: 'Checked in',
  checked_in: 'Checked in',
  duplicate_refunded: 'Extra charge refunded',
  mixed: 'Mixed',
}

export function StatusChip({ status }: { status: string }) {
  return (
    <span className={cx('inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold', chipStyles[status] ?? chipStyles.mixed)}>
      {chipLabels[status] ?? status}
    </span>
  )
}

/* Forms --------------------------------------------------------------- */

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  hint?: string
  error?: string
}

export const Field = forwardRef<HTMLInputElement, FieldProps>(function Field(
  { label, hint, error, className, id, ...rest },
  ref,
) {
  const autoId = useId()
  const inputId = id ?? autoId
  const hintId = hint ? `${inputId}-hint` : undefined
  const errorId = error ? `${inputId}-error` : undefined
  return (
    <div className={className}>
      <label htmlFor={inputId} className="mb-1 block text-sm font-medium text-slate-800">
        {label}
      </label>
      {hint && (
        <p id={hintId} className="mb-1 text-sm text-slate-600">
          {hint}
        </p>
      )}
      <input
        ref={ref}
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={[hintId, errorId].filter(Boolean).join(' ') || undefined}
        className={cx(
          'tap block w-full rounded-lg border bg-white px-3 py-2.5 text-base text-slate-900 placeholder:text-slate-500',
          error ? 'border-red-600' : 'border-slate-500',
        )}
        {...rest}
      />
      {error && (
        <p id={errorId} className="mt-1 text-sm font-medium text-red-700">
          {error}
        </p>
      )}
    </div>
  )
})

interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string
}

export function SelectField({ label, className, id, children, ...rest }: SelectFieldProps) {
  const autoId = useId()
  const selectId = id ?? autoId
  return (
    <div className={className}>
      <label htmlFor={selectId} className="mb-1 block text-sm font-medium text-slate-800">
        {label}
      </label>
      <select
        id={selectId}
        className="tap block w-full rounded-lg border border-slate-500 bg-white px-3 py-2.5 text-base text-slate-900"
        {...rest}
      >
        {children}
      </select>
    </div>
  )
}

/* Dialog: native <dialog> gives focus trapping, Esc, and inert background */

export function Dialog({
  open,
  title,
  children,
  actions,
  onClose,
  role = 'dialog',
  dismissible = true,
}: {
  open: boolean
  title: string
  children: ReactNode
  actions: ReactNode
  onClose: () => void
  role?: 'dialog' | 'alertdialog'
  dismissible?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const bodyId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      role={role}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => {
        event.preventDefault()
        if (dismissible) onClose()
      }}
      className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-xl bg-white p-0 text-slate-900 shadow-xl"
    >
      {open && (
        <div className="p-5">
          <h2 id={titleId} className="text-lg font-bold">
            {title}
          </h2>
          <div id={bodyId} className="mt-2 text-slate-700">
            {children}
          </div>
          <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">{actions}</div>
        </div>
      )}
    </dialog>
  )
}

export const TABLE_FRAME = 'overflow-x-auto rounded-lg border border-slate-200 bg-white'
