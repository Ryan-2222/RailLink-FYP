import type { ReactNode } from 'react'
import Svg, { Circle, Path } from 'react-native-svg'

/**
 * Tab glyphs painted with react-native-svg.
 * Expo Go often draws a font icon as an empty box when the font is not in the
 * client, so these stay vectors in Expo Go and in a standalone build.
 */
export type TabIconProps = { color: string; size: number }

function Glyph({ size, children }: { size: number; children: ReactNode }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" pointerEvents="none">
      {children}
    </Svg>
  )
}

function pen(color: string) {
  return {
    fill: 'none' as const,
    stroke: color,
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  }
}

export function SearchTabIcon({ color, size }: TabIconProps) {
  const ink = pen(color)
  return (
    <Glyph size={size}>
      <Circle cx={11} cy={11} r={8} {...ink} />
      <Path d="m21 21-4.3-4.3" {...ink} />
    </Glyph>
  )
}

/** Same ticket outline as the website navigation. */
export function TicketsTabIcon({ color, size }: TabIconProps) {
  const ink = pen(color)
  return (
    <Glyph size={size}>
      <Path d="M3 8a2 2 0 0 0 2-2h14a2 2 0 0 0 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 0-2 2H5a2 2 0 0 0-2-2v-2a2 2 0 0 0 0-4z" {...ink} />
      <Path d="M14 6v12" strokeDasharray="2 2" {...ink} />
    </Glyph>
  )
}

/** Same list outline as the website Orders item. */
export function OrdersTabIcon({ color, size }: TabIconProps) {
  const ink = pen(color)
  return (
    <Glyph size={size}>
      <Path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" {...ink} />
    </Glyph>
  )
}

/** Same person outline as the website Account item. */
export function AccountTabIcon({ color, size }: TabIconProps) {
  const ink = pen(color)
  return (
    <Glyph size={size}>
      <Circle cx={12} cy={8} r={4} {...ink} />
      <Path d="M4 21a8 8 0 0 1 16 0" {...ink} />
    </Glyph>
  )
}

/** Scan corners: the admin Gate tab reads ticket QR codes. */
export function GateTabIcon({ color, size }: TabIconProps) {
  const ink = pen(color)
  return (
    <Glyph size={size}>
      <Path d="M3 7V5a2 2 0 0 1 2-2h2" {...ink} />
      <Path d="M17 3h2a2 2 0 0 1 2 2v2" {...ink} />
      <Path d="M21 17v2a2 2 0 0 1-2 2h-2" {...ink} />
      <Path d="M7 21H5a2 2 0 0 1-2-2v-2" {...ink} />
      <Path d="M7 12h10" {...ink} />
    </Glyph>
  )
}
