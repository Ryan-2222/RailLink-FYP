import { describe, expect, it } from 'vitest'
import { SOLD_OUT_SENTENCE, segmentIsSoldOut } from '../src/soldOut'

describe('sold-out seat map', () => {
  it('uses the same sentence as a sold-out hold', () => {
    expect(SOLD_OUT_SENTENCE).toBe('This part of the journey is sold out. Please choose another train.')
  })

  it('is sold out only when every loaded seat is taken', () => {
    expect(segmentIsSoldOut(undefined)).toBe(false)
    expect(segmentIsSoldOut([])).toBe(false)
    expect(segmentIsSoldOut([{ taken: false }, { taken: true }])).toBe(false)
    expect(segmentIsSoldOut([{ taken: true }, { taken: true }])).toBe(true)
  })
})
