import assert from 'node:assert/strict'
import { test } from 'node:test'
import { QueryClient } from '@tanstack/react-query'
import { keys } from '../src/lib/queryKeys.ts'

test('inventory changes invalidate every cached mobile journey search', async () => {
  const client = new QueryClient()
  const searches = [keys.search('A', 'B', '2027-01-02'), keys.search('C', 'D', '2027-01-03', 2)]
  for (const key of searches) client.setQueryData(key, [{ remaining_seats: 4 }])
  client.setQueryData(keys.stations, ['A', 'B'])
  await client.invalidateQueries({ queryKey: keys.searchRoot })
  for (const key of searches) assert.equal(client.getQueryState(key)?.isInvalidated, true)
  assert.equal(client.getQueryState(keys.stations)?.isInvalidated, false)
  client.clear()
})
