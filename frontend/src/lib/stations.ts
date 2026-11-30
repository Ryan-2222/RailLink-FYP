/** Passenger-facing station names. Older Kowloon labels still select HKW. */
const HKW_NAME = 'Hong Kong West Kowloon'

const DISPLAY: Record<string, string> = {
  HKW: HKW_NAME,
  XiJiuLong: HKW_NAME,
  'Hong Kong West Kowloon Station': HKW_NAME,
  FTN: 'Futian',
  Futian: 'Futian',
  SZN: 'ShenZhenbei',
  'Shenzhen North': 'ShenZhenbei',
  HMN: 'Humen',
  Humen: 'Humen',
  GZS: 'GuangZhouNan',
  'Guangzhou South': 'GuangZhouNan',
}

/** Extra text that should still find the station. Keyed by code. */
const ALIASES: Record<string, readonly string[]> = {
  HKW: [
    'XiJiuLong',
    'xijiulong',
    'xianggangxijiulong',
    'West Kowloon',
    'Hong Kong West Kowloon',
    'Hong Kong West Kowloon Station',
    '西九龍',
    '西九龙',
    '香港西九龍',
    '香港西九龙',
    '西九',
  ],
}

export function stationLabel(nameOrCode: string | null | undefined): string {
  if (!nameOrCode) return ''
  return DISPLAY[nameOrCode] ?? nameOrCode
}

export function stationSearchTerms(station: { name: string; code: string }): string[] {
  return [
    station.name,
    station.code,
    stationLabel(station.name),
    stationLabel(station.code),
    ...(ALIASES[station.code] ?? []),
  ]
}

/** Stop lists from search arrive as "Name - Name". */
export function stationPath(path: string): string {
  return path
    .split(' - ')
    .map((part) => stationLabel(part.trim()))
    .join(' → ')
}
