/**
 * Passenger-facing station names. The API may store a longer English name;
 * the screens only show these compact pinyin labels.
 */
const COMPACT: Record<string, string> = {
  HKW: 'XiJiuLong',
  'Hong Kong West Kowloon': 'XiJiuLong',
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
  return COMPACT[nameOrCode] ?? nameOrCode
}

/** Stop lists from search arrive as "Name - Name". */
export function stationPath(path: string): string {
  return path
    .split(' - ')
    .map((part) => stationLabel(part.trim()))
    .join(' → ')
}
