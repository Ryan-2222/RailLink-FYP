/**
 * The other-date box follows the selected day. A chip tap clears any draft.
 * Typing a full YYYY-MM-DD commits that day so the matching chip can light up.
 * A half-written value stays in the box and does not move the chips.
 */
export function shownTravelDate(selected: string, draft: string | null): string {
  return draft ?? selected
}

/** Null means the text is a finished date and the draft should be cleared. */
export function travelDateDraft(text: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? null : text
}
