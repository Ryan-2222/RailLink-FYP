import { expect, it, vi } from 'vitest'
import { chatBody } from '../src/endpoints'
import { nowLocalStamp, todayIso } from '../src/format'

it('keeps the newest message within the server limit without trimming the visible chat', () => {
  const messages = Array.from({ length: 21 }, (_, id) => ({ id }))
  expect(chatBody(messages).messages).toEqual(messages.slice(1))
  expect(messages).toHaveLength(21)
  expect(chatBody(messages.slice(0, 1)).messages).toEqual([{ id: 0 }])
})

it('uses Hong Kong wall time across a UTC date boundary', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-31T16:01:00Z'))
  try {
    expect(todayIso()).toBe('2027-01-01')
    expect(nowLocalStamp()).toBe('2027-01-01T00:01')
  } finally {
    now.mockRestore()
  }
})
