import assert from 'node:assert/strict'
import { test } from 'node:test'
import { shownTravelDate, travelDateDraft } from '../src/lib/travelDate.ts'

test('a day chip replaces the other-date box with that day', () => {
  assert.equal(shownTravelDate('2026-11-26', null), '2026-11-26')
  assert.equal(shownTravelDate('2026-11-27', null), '2026-11-27')
  assert.equal(shownTravelDate('2026-11-28', null), '2026-11-28')
})

test('an unfinished date stays in the box and a finished date selects that day', () => {
  assert.equal(shownTravelDate('2026-11-26', '2026-11-2'), '2026-11-2')
  assert.equal(travelDateDraft('2026-11-2'), '2026-11-2')
  assert.equal(travelDateDraft(''), '')
  assert.equal(travelDateDraft('2026-11-28'), null)
  assert.equal(shownTravelDate('2026-11-28', travelDateDraft('2026-11-28')), '2026-11-28')
})
