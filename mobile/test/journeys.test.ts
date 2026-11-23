import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bookingRequest, groupJourneyOffers, isDirectArrival, journeyFilterEmpty, parseJourneyOffers, tripFromTickets } from '../src/lib/journeys.ts'
import { stationLabel } from '../src/lib/stations.ts'

const direct = {
  changes: 0,
  service_date: '2026-11-17',
  origin: 'Hong Kong West Kowloon',
  destination: 'GuangZhouNan',
  depart_at: '2026-11-17T09:00:00',
  arrive_at: '2026-11-17T10:00:00',
  duration_minutes: 60,
  fare: '120.00',
  interchange: null,
  wait_minutes: null,
  legs: [
    {
      schedule_id: 7,
      train_code: 'G6531',
      service_date: '2026-11-17',
      board_station_id: 1,
      alight_station_id: 3,
      origin: 'Hong Kong West Kowloon',
      destination: 'GuangZhouNan',
      depart_at: '2026-11-17T09:00:00',
      arrive_at: '2026-11-17T10:00:00',
      fare: '120.00',
      path: 'Hong Kong West Kowloon - GuangZhouNan',
      remaining_seats: 12,
    },
  ],
}

const transfer = {
  changes: 1,
  service_date: '2026-11-17',
  origin: 'XiJiuLong',
  destination: 'Guangzhou South',
  depart_at: '2026-11-17T09:00:00',
  arrive_at: '2026-11-17T11:30:00',
  duration_minutes: 150,
  fare: '180.00',
  interchange: 'Futian',
  wait_minutes: 25,
  legs: [
    {
      schedule_id: 7,
      train_code: 'G6531',
      service_date: '2026-11-17',
      board_station_id: 1,
      alight_station_id: 2,
      origin: 'XiJiuLong',
      destination: 'Futian',
      depart_at: '2026-11-17T09:00:00',
      arrive_at: '2026-11-17T09:40:00',
      fare: '68.00',
      path: 'XiJiuLong - Futian',
      remaining_seats: 4,
    },
    {
      schedule_id: 8,
      train_code: 'G1002',
      service_date: '2026-11-17',
      board_station_id: 2,
      alight_station_id: 3,
      origin: 'Futian',
      destination: 'Guangzhou South',
      depart_at: '2026-11-17T10:05:00',
      arrive_at: '2026-11-17T11:30:00',
      fare: '112.00',
      path: 'Futian - Guangzhou South',
      remaining_seats: 9,
    },
  ],
}

test('journey search keeps a direct train and a one-change itinerary', () => {
  const offers = parseJourneyOffers([direct, transfer, { changes: 2, legs: [{}, {}, {}] }, { train_code: 'no legs' }])
  assert.equal(offers.length, 2)
  assert.equal(offers[0].changes, 0)
  assert.equal(offers[0].legs[0].train_code, 'G6531')
  assert.equal(offers[1].changes, 1)
  assert.equal(offers[1].interchange, 'Futian')
  assert.equal(offers[1].wait_minutes, 25)
  assert.deepEqual(
    offers[1].legs.map((leg) => leg.train_code),
    ['G6531', 'G1002'],
  )
})

test('search results put Direct Arrival above Interchange and drop empty sections', () => {
  const laterDirect = {
    ...direct,
    depart_at: '2026-11-17T18:00:00',
    legs: [{ ...direct.legs[0], schedule_id: 9, train_code: 'G7001', depart_at: '2026-11-17T18:00:00' }],
  }
  const grouped = groupJourneyOffers([transfer, direct, laterDirect])
  assert.deepEqual(
    grouped.map((section) => section.title),
    ['Direct Arrival', 'Interchange'],
  )
  assert.equal(grouped[0].detail, 'No change of train')
  assert.equal(grouped[1].detail, 'One change of train')
  assert.deepEqual(
    grouped[0].offers.map((offer) => offer.legs[0].train_code),
    ['G6531', 'G7001'],
  )
  assert.equal(grouped[1].offers[0].interchange, 'Futian')

  assert.deepEqual(
    groupJourneyOffers([direct]).map((section) => section.id),
    ['direct'],
  )
  assert.deepEqual(
    groupJourneyOffers([transfer]).map((section) => section.id),
    ['interchange'],
  )
})

test('the journey filter shows all, direct arrivals only, or interchange only', () => {
  const offers = [transfer, direct]
  assert.equal(groupJourneyOffers(offers, 'all').length, 2)
  assert.deepEqual(
    groupJourneyOffers(offers, 'direct').map((section) => section.title),
    ['Direct Arrival'],
  )
  assert.equal(groupJourneyOffers(offers, 'direct')[0].offers.length, 1)
  assert.deepEqual(
    groupJourneyOffers(offers, 'interchange').map((section) => section.title),
    ['Interchange'],
  )
  assert.deepEqual(groupJourneyOffers([direct], 'interchange'), [])
  assert.deepEqual(groupJourneyOffers([transfer], 'direct'), [])
  assert.equal(journeyFilterEmpty('direct')?.title, 'No direct arrivals')
  assert.equal(journeyFilterEmpty('interchange')?.title, 'No interchange journeys')
  assert.equal(journeyFilterEmpty('all'), null)
})

test('a second leg is an interchange even when changes says direct', () => {
  assert.equal(isDirectArrival(direct), true)
  assert.equal(isDirectArrival(transfer), false)
  assert.equal(isDirectArrival({ ...transfer, changes: 0, interchange: null, wait_minutes: null }), false)
  assert.equal(isDirectArrival({ ...direct, changes: 1 }), false)
})

test('a direct booking is one train and a transfer is one order with two legs', () => {
  const directBody = bookingRequest(['Ada Lovelace'], [
    { scheduleId: 7, boardStationId: 1, alightStationId: 3, seats: ['02A'] },
  ])
  assert.deepEqual(directBody, {
    schedule_id: 7,
    board_station_id: 1,
    alight_station_id: 3,
    seat_nos: ['02A'],
    passenger_names: ['Ada Lovelace'],
  })
  assert.equal('legs' in directBody, false)

  const transferBody = bookingRequest(['Ada Lovelace', 'Grace Hopper'], [
    { scheduleId: 7, boardStationId: 1, alightStationId: 2, seats: ['02A', '02B'] },
    { scheduleId: 8, boardStationId: 2, alightStationId: 3, seats: ['03A', '03B'] },
  ])
  assert.equal('schedule_id' in transferBody, false)
  assert.deepEqual(transferBody, {
    passenger_names: ['Ada Lovelace', 'Grace Hopper'],
    legs: [
      { schedule_id: 7, board_station_id: 1, alight_station_id: 2, seat_nos: ['02A', '02B'] },
      { schedule_id: 8, board_station_id: 2, alight_station_id: 3, seat_nos: ['03A', '03B'] },
    ],
  })
})

test('tickets for two trains read as one trip with the change and the wait', () => {
  const trip = tripFromTickets([
    {
      id: 2,
      schedule_id: 8,
      train_code: 'G1002',
      service_date: '2026-11-17',
      origin: 'Futian',
      destination: 'Guangzhou South',
      depart_at: '2026-11-17T10:05:00',
      arrive_at: '2026-11-17T11:30:00',
      seat_no: '03A',
      passenger_name: 'Ada Lovelace',
    },
    {
      id: 1,
      schedule_id: 7,
      train_code: 'G6531',
      service_date: '2026-11-17',
      origin: 'XiJiuLong',
      destination: 'Futian',
      depart_at: '2026-11-17T09:00:00',
      arrive_at: '2026-11-17T09:40:00',
      seat_no: '02A',
      passenger_name: 'Ada Lovelace',
    },
  ])
  assert.equal(trip.transfer, true)
  assert.equal(trip.interchange, 'Futian')
  assert.equal(trip.waitMinutes, 25)
  assert.deepEqual(
    trip.legs.map((leg) => leg.trainCode),
    ['G6531', 'G1002'],
  )
  assert.equal(stationLabel(trip.legs[0].origin), 'Hong Kong West Kowloon')
  assert.equal(stationLabel('Guangzhou South'), 'GuangZhouNan')
  assert.equal(stationLabel('Hong Kong West Kowloon Station'), 'Hong Kong West Kowloon')
})
