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

export function stationLabel(nameOrCode: string | null | undefined): string {
  if (!nameOrCode) return ''
  return DISPLAY[nameOrCode] ?? nameOrCode
}
