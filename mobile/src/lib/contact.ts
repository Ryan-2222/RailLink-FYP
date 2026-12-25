export { contactFields, contactProblems } from '../../../shared/src/journey.ts'

export function contactLine(email?: string | null, phone?: string | null): string {
  return [email, phone].filter((part): part is string => Boolean(part && part.trim())).join(' · ')
}
