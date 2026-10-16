import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Seat } from '@/lib/api/types'
import { FRONT, PAD, placeSeats, SEAT, SECTION_H, VESTIBULE, WALL, type PlacedSeat } from '../../../../shared/src/seatGeometry.ts'
import { buildLayout, describeSeat } from './seatLayout'

type Placed = PlacedSeat

export interface SeatMapProps {
  seats: Seat[]
  selected: string[]
  conflicts?: string[]
  disabled?: boolean
  label: string
  onToggle: (seatNo: string) => void
  /** The seat under the pointer or keyboard focus, as its spoken description. Null when there is none. */
  onInspect?: (description: string | null) => void
}

export function SeatMap({ seats, selected, conflicts = [], disabled = false, label, onToggle, onInspect }: SeatMapProps) {
  const rawId = useId()
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, '')
  const layout = useMemo(() => buildLayout(seats), [seats])
  const refs = useRef(new Map<string, SVGGElement>())
  const [focusRing, setFocusRing] = useState<string | null>(null)

  const geometry = useMemo(() => placeSeats(layout), [layout])

  const byRow = useMemo(() => {
    const rows: Placed[][] = []
    for (const p of geometry.placed) (rows[p.rowIndex] ??= []).push(p)
    return rows.filter(Boolean)
  }, [geometry])

  // Roving tabindex: exactly one seat is in the tab order; arrows move it.
  const [active, setActive] = useState<string | null>(null)
  const tabStop =
    (active && geometry.placed.some((p) => p.seat.seat_no === active) && active) ||
    selected[0] ||
    geometry.placed.find((p) => !p.seat.taken)?.seat.seat_no ||
    geometry.placed[0]?.seat.seat_no

  function moveFocus(target: Placed | undefined) {
    if (!target) return
    setActive(target.seat.seat_no)
    refs.current.get(target.seat.seat_no)?.focus()
  }

  function onKeyDown(event: KeyboardEvent<SVGGElement>, current: Placed) {
    const rowIndex = byRow.findIndex((r) => r.includes(current))
    const row = byRow[rowIndex]
    const col = row.indexOf(current)
    const nearestIn = (other: Placed[] | undefined) =>
      other?.reduce((best, p) => (Math.abs(p.x - current.x) < Math.abs(best.x - current.x) ? p : best))

    switch (event.key) {
      case 'ArrowRight':
        moveFocus(row[col + 1])
        break
      case 'ArrowLeft':
        moveFocus(row[col - 1])
        break
      case 'ArrowDown':
        moveFocus(nearestIn(byRow[rowIndex + 1]))
        break
      case 'ArrowUp':
        moveFocus(nearestIn(byRow[rowIndex - 1]))
        break
      case 'Home':
        moveFocus(event.ctrlKey ? byRow[0]?.[0] : row[0])
        break
      case 'End':
        moveFocus(event.ctrlKey ? byRow.at(-1)?.at(-1) : row.at(-1))
        break
      case 'Enter':
      case ' ':
        if (!current.seat.taken && !disabled) onToggle(current.seat.seat_no)
        break
      default:
        return
    }
    event.preventDefault()
  }

  const { width, height, bodyW } = geometry
  const doorY = [FRONT + 10, height - VESTIBULE + 2]

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="mx-auto block h-auto w-full max-w-sm select-none"
      role="group"
      aria-label={label}
      aria-describedby={`${uid}-help`}
    >
      <desc id={`${uid}-help`}>
        Use the arrow keys to move between seats and Space or Enter to choose one. The front of the train is at the top.
      </desc>
      <defs>
        <pattern id={`${uid}-hatch`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" className="fill-seat-sold" />
          <line x1="0" y1="0" x2="0" y2="6" strokeWidth="2" className="stroke-slate-400" />
        </pattern>
      </defs>

      {/* Car body, drawn decoratively; the seats carry the semantics. */}
      <g aria-hidden="true">
        <text x={width / 2} y={16} textAnchor="middle" className="fill-slate-600 text-[11px] font-semibold">
          ▲ Front of train
        </text>
        <rect
          x={PAD}
          y={FRONT}
          width={bodyW}
          height={height - FRONT - 4}
          rx={26}
          className="fill-slate-100 stroke-slate-500"
          strokeWidth={WALL / 2}
        />
        {doorY.map((dy) => (
          <g key={dy}>
            <rect x={PAD - 3} y={dy} width={WALL + 2} height={30} rx={2} className="fill-brand-700" />
            <rect x={PAD + bodyW - WALL + 1} y={dy} width={WALL + 2} height={30} rx={2} className="fill-brand-700" />
          </g>
        ))}
        {geometry.windows.map((wy) => (
          <g key={wy}>
            <rect x={PAD - 1} y={wy} width={4} height={26} rx={2} className="fill-sky-300" />
            <rect x={PAD + bodyW - 3} y={wy} width={4} height={26} rx={2} className="fill-sky-300" />
          </g>
        ))}
        <text x={width / 2} y={FRONT + 34} textAnchor="middle" className="fill-slate-600 text-[10px]">
          Doors · Luggage
        </text>
        <text x={width / 2} y={height - VESTIBULE / 2 + 2} textAnchor="middle" className="fill-slate-600 text-[10px]">
          Doors · WC
        </text>
        {geometry.sections.map((s) => (
          <g key={s.y}>
            <rect
              x={geometry.contentX}
              y={s.y + 2}
              width={geometry.innerW}
              height={SECTION_H - 8}
              rx={9}
              className={s.business ? 'fill-amber-100' : 'fill-slate-200'}
            />
            <text
              x={width / 2}
              y={s.y + SECTION_H / 2 + 1}
              textAnchor="middle"
              className={s.business ? 'fill-amber-900 text-[10px] font-semibold' : 'fill-slate-700 text-[10px] font-semibold'}
            >
              {s.label}
            </text>
          </g>
        ))}
        {geometry.rowLabels.map((r) => (
          <text key={`${r.row}-${r.y}`} x={r.x} y={r.y + 4} textAnchor="middle" className="fill-slate-600 text-[11px] font-medium">
            {r.row}
          </text>
        ))}
      </g>

      {geometry.placed.map((p) => {
        const no = p.seat.seat_no
        const isSelected = selected.includes(no)
        return (
          <SeatGlyph
            key={no}
            placed={p}
            selected={isSelected}
            conflict={conflicts.includes(no)}
            focused={focusRing === no}
            hatchId={`${uid}-hatch`}
            tabIndex={no === tabStop ? 0 : -1}
            ariaLabel={describeSeat(p.seat, isSelected)}
            disabled={disabled}
            refCallback={(el) => {
              if (el) refs.current.set(no, el)
              else refs.current.delete(no)
            }}
            onActivate={() => {
              setActive(no)
              if (!p.seat.taken && !disabled) onToggle(no)
            }}
            onKeyDown={(e) => onKeyDown(e, p)}
            onFocus={(el) => {
              setActive(no)
              setFocusRing(el.matches(':focus-visible') ? no : null)
              onInspect?.(describeSeat(p.seat, isSelected))
            }}
            onBlur={() => {
              setFocusRing((f) => (f === no ? null : f))
              onInspect?.(null)
            }}
            onHover={(over) => onInspect?.(over ? describeSeat(p.seat, isSelected) : null)}
          />
        )
      })}
    </svg>
  )
}

function SeatGlyph({
  placed,
  selected,
  conflict,
  focused,
  hatchId,
  tabIndex,
  ariaLabel,
  disabled,
  refCallback,
  onActivate,
  onKeyDown,
  onFocus,
  onBlur,
  onHover,
}: {
  placed: Placed
  selected: boolean
  conflict: boolean
  focused: boolean
  hatchId: string
  tabIndex: number
  ariaLabel: string
  disabled: boolean
  refCallback: (el: SVGGElement | null) => void
  onActivate: () => void
  onKeyDown: (event: KeyboardEvent<SVGGElement>) => void
  onFocus: (el: SVGGElement) => void
  onBlur: () => void
  onHover: (over: boolean) => void
}) {
  const { seat, x, y } = placed
  const sold = seat.taken
  const business = seat.seatClass === 'business'

  // Colour is never the only cue: sold seats are hatched with a cross,
  // selected seats carry a tick, business seats a crown bar.
  const body = sold
    ? 'stroke-slate-400'
    : selected
      ? 'fill-seat-selected stroke-seat-selected-edge'
      : business
        ? 'fill-seat-business stroke-seat-business-edge'
        : 'fill-seat-available stroke-seat-available-edge'
  const back = sold ? 'fill-slate-400' : selected ? 'fill-seat-selected-edge' : business ? 'fill-seat-business-edge' : 'fill-slate-500'
  const text = selected ? 'fill-white' : business ? 'fill-amber-950' : 'fill-slate-800'

  return (
    <g
      ref={refCallback}
      role="checkbox"
      aria-checked={selected}
      aria-disabled={sold || disabled || undefined}
      aria-label={ariaLabel}
      tabIndex={tabIndex}
      data-seat={seat.seat_no}
      className={sold ? 'cursor-not-allowed outline-none' : 'cursor-pointer outline-none'}
      onClick={onActivate}
      onKeyDown={onKeyDown}
      onFocus={(e) => onFocus(e.currentTarget)}
      onBlur={onBlur}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      {/* Invisible hit area covering the whole cell. */}
      <rect x={x - 3} y={y - 3} width={SEAT + 6} height={SEAT + 6} fill="transparent" />
      <rect
        x={x}
        y={y}
        width={SEAT}
        height={SEAT - 4}
        rx={8}
        className={body}
        fill={sold ? `url(#${hatchId})` : undefined}
        strokeWidth={2}
      />
      <rect x={x + 3} y={y + SEAT - 11} width={SEAT - 6} height={8} rx={4} className={back} />
      {business && !sold && <rect x={x + 10} y={y + 3} width={SEAT - 20} height={3} rx={1.5} className="fill-seat-business-edge" />}

      {sold ? (
        <path
          d={`M${x + 13} ${y + 8} l14 14 M${x + 27} ${y + 8} l-14 14`}
          className="stroke-seat-sold-mark"
          strokeWidth={3}
          strokeLinecap="round"
        />
      ) : selected ? (
        <>
          <path
            d={`M${x + 12} ${y + 12} l5 5 l10 -10`}
            className="stroke-white"
            strokeWidth={3}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <text x={x + SEAT / 2} y={y + 25} textAnchor="middle" className={`${text} text-[9px] font-bold`}>
            {seat.seat_no}
          </text>
        </>
      ) : (
        <text x={x + SEAT / 2} y={y + 20} textAnchor="middle" className={`${text} text-[11px] font-semibold`}>
          {seat.seat_no}
        </text>
      )}

      {conflict && (
        <rect
          x={x - 4}
          y={y - 4}
          width={SEAT + 8}
          height={SEAT + 4}
          rx={11}
          fill="none"
          className="stroke-red-600"
          strokeWidth={2.5}
          strokeDasharray="5 3"
        />
      )}
      {focused && (
        <rect
          x={x - 5}
          y={y - 5}
          width={SEAT + 10}
          height={SEAT + 6}
          rx={12}
          fill="none"
          className="stroke-brand-700"
          strokeWidth={3}
        />
      )}
    </g>
  )
}

export function SeatLegend() {
  const items = [
    { label: 'Available', body: 'fill-seat-available stroke-seat-available-edge', mark: null },
    { label: 'Selected', body: 'fill-seat-selected stroke-seat-selected-edge', mark: 'tick' },
    { label: 'Sold', body: 'fill-seat-sold stroke-slate-400', mark: 'cross' },
    { label: 'Business', body: 'fill-seat-business stroke-seat-business-edge', mark: 'bar' },
  ] as const
  return (
    <ul className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm text-slate-700" aria-label="Seat colours">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <svg viewBox="0 0 24 24" className="size-6" aria-hidden="true">
            <rect x="2" y="2" width="20" height="18" rx="5" className={item.body} strokeWidth="2" />
            {item.mark === 'tick' && <path d="m7 11 3 3 6-6" className="stroke-white" strokeWidth="2.5" fill="none" strokeLinecap="round" />}
            {item.mark === 'cross' && <path d="M8 7l8 8M16 7l-8 8" className="stroke-seat-sold-mark" strokeWidth="2.5" strokeLinecap="round" />}
            {item.mark === 'bar' && <rect x="7" y="5" width="10" height="2.5" rx="1" className="fill-seat-business-edge" />}
          </svg>
          {item.label}
        </li>
      ))}
    </ul>
  )
}
