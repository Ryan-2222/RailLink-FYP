/** Same sentence as the API when a hold finds every seat on the segment taken. */
export const SOLD_OUT_SENTENCE = 'This part of the journey is sold out. Please choose another train.'

/** True when the seat map loaded and every seat on this segment is taken. */
export function segmentIsSoldOut(seats: { taken: boolean }[] | null | undefined): boolean {
  return Boolean(seats && seats.length > 0 && seats.every((seat) => seat.taken))
}
