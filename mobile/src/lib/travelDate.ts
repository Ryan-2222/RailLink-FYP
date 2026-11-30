/** A finished YYYY-MM-DD selects that day. A half-written value stays in the box. */
export function shownTravelDate(selected: string, draft: string | null): string {
  return draft ?? selected
}

/** Null means the text is a finished date and the draft should be cleared. */
export function travelDateDraft(text: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? null : text
}
