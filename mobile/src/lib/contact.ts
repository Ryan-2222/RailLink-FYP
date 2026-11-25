/** Same rules as the web booking form. Blank contact details are allowed. */

export function contactProblems(email: string, phone: string): { email?: string; phone?: string } {
  const problems: { email?: string; phone?: string } = {}
  const trimmedEmail = email.trim()
  if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
    problems.email = 'Enter a valid email, or leave it blank'
  }
  const trimmedPhone = phone.trim()
  if (trimmedPhone) {
    const digits = trimmedPhone.replace(/\D/g, '')
    if (!/^[0-9+().\-\s]+$/.test(trimmedPhone) || digits.length < 6 || trimmedPhone.length > 32) {
      problems.phone = 'Enter a valid phone number, or leave it blank'
    }
  }
  return problems
}

export function contactFields(email: string, phone: string): { contact_email: string | null; contact_phone: string | null } {
  return {
    contact_email: email.trim() || null,
    contact_phone: phone.trim() || null,
  }
}

export function contactLine(email?: string | null, phone?: string | null): string {
  return [email, phone].filter((part): part is string => Boolean(part && part.trim())).join(' · ')
}
