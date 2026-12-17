import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_JOURNEY_FILTERS,
  DIRECT_TRAINS_ONLY,
  JOURNEY_CHECKBOXES,
  JOURNEY_FILTERS,
  JOURNEY_SORTS,
  LEAVING_AFTER,
  bookHref,
  bookingRequest,
  groupJourneyOffers,
  isDirectArrival,
  journeyFilterEmpty,
  journeyFiltersActive,
  journeyListEmpty,
  listJourneySections,
  parseJourneyOffers,
  tripFromTickets,
  type JourneyListFilters,
  type JourneyOffer,
} from '../src/lib/journeys.ts'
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

const baseFilters = (patch: Partial<JourneyListFilters> = {}): JourneyListFilters => ({ ...DEFAULT_JOURNEY_FILTERS, ...patch })

function retimed(base: JourneyOffer, depart: string, arrive: string, fare: string, code: string): JourneyOffer {
  return {
    ...base,
    depart_at: depart,
    arrive_at: arrive,
    fare,
    legs: base.legs.map((leg, index) => ({
      ...leg,
      train_code: index === 0 ? code : leg.train_code,
      depart_at: index === 0 ? depart : leg.depart_at,
      arrive_at: index === base.legs.length - 1 ? arrive : leg.arrive_at,
    })),
  }
}

test('sort and time filters stay inside Direct Arrival and Interchange', () => {
  const earlyChange = retimed(transfer, '2026-11-17T07:30:00', '2026-11-17T08:10:00', '300.00', 'G8101')
  earlyChange.legs[1] = { ...earlyChange.legs[1], train_code: 'G8103' }
  const directTrain = retimed(direct, '2026-11-17T08:15:00', '2026-11-17T10:15:00', '180.00', 'G6531')
  const eveningDirect = retimed(direct, '2026-11-17T18:00:00', '2026-11-17T19:00:00', '90.00', 'G7001')
  eveningDirect.legs[0] = { ...eveningDirect.legs[0], schedule_id: 11 }
  const laterChange = retimed(transfer, '2026-11-17T18:05:00', '2026-11-17T20:00:00', '100.00', 'G8111')
  laterChange.legs = laterChange.legs.map((leg, index) => ({
    ...leg,
    schedule_id: leg.schedule_id + 4,
    train_code: index === 0 ? 'G8111' : 'G8113',
  }))
  const offers = [laterChange, eveningDirect, directTrain, earlyChange]
  const now = '2026-11-17T06:00'

  const earliest = listJourneySections(offers, baseFilters(), now)
  assert.deepEqual(
    earliest.map((section) => section.title),
    ['Direct Arrival', 'Interchange'],
  )
  assert.deepEqual(
    earliest[0].offers.map((offer) => offer.legs[0].train_code),
    ['G6531', 'G7001'],
  )
  assert.deepEqual(
    earliest[1].offers.map((offer) => offer.legs[0].train_code),
    ['G8101', 'G8111'],
  )

  const shortest = listJourneySections(offers, baseFilters({ sort: 'duration' }), now)
  assert.deepEqual(
    shortest.map((section) => section.id),
    ['direct', 'interchange'],
  )
  assert.deepEqual(
    shortest[0].offers.map((offer) => offer.legs[0].train_code),
    ['G7001', 'G6531'],
  )
  assert.deepEqual(
    shortest[1].offers.map((offer) => offer.legs[0].train_code),
    ['G8101', 'G8111'],
  )

  const cheapest = listJourneySections(offers, baseFilters({ sort: 'fare' }), now)
  assert.deepEqual(
    cheapest[0].offers.map((offer) => offer.legs[0].train_code),
    ['G7001', 'G6531'],
  )
  assert.deepEqual(
    cheapest[1].offers.map((offer) => offer.legs[0].train_code),
    ['G8111', 'G8101'],
  )
  assert.deepEqual(
    cheapest.map((section) => section.title),
    ['Direct Arrival', 'Interchange'],
  )

  const afterSix = listJourneySections(offers, baseFilters({ after: '18:00' }), now)
  assert.deepEqual(
    afterSix[0].offers.map((offer) => offer.legs[0].train_code),
    ['G7001'],
  )
  assert.deepEqual(
    afterSix[1].offers.map((offer) => offer.legs[0].train_code),
    ['G8111'],
  )
  const justBefore = retimed(direct, '2026-11-17T17:59:00', '2026-11-17T18:30:00', '90.00', 'G7002')
  assert.equal(listJourneySections([justBefore], baseFilters({ after: '18:00' }), now).length, 0)

  const departed = listJourneySections(offers, baseFilters({ hideDeparted: true }), '2026-11-17T08:15')
  assert.deepEqual(
    departed.map((section) => section.id),
    ['direct', 'interchange'],
  )
  assert.deepEqual(
    departed[0].offers.map((offer) => offer.legs[0].train_code),
    ['G7001'],
  )
  assert.deepEqual(
    departed[1].offers.map((offer) => offer.legs[0].train_code),
    ['G8111'],
  )

  const soldOut = {
    ...directTrain,
    legs: directTrain.legs.map((leg) => ({ ...leg, remaining_seats: 0 })),
  }
  const inStock = listJourneySections([soldOut, earlyChange], baseFilters({ hideSoldOut: true }), now)
  assert.deepEqual(
    inStock.map((section) => section.id),
    ['interchange'],
  )

  assert.deepEqual(
    listJourneySections(offers, baseFilters({ kind: 'direct' }), now).map((section) => section.title),
    ['Direct Arrival'],
  )
  assert.deepEqual(
    listJourneySections(offers, baseFilters({ kind: 'interchange' }), now).map((section) => section.title),
    ['Interchange'],
  )
  assert.equal(journeyListEmpty(baseFilters({ kind: 'direct' })).title, 'No direct arrivals')
  assert.equal(journeyListEmpty(baseFilters({ kind: 'interchange' })).title, 'No interchange journeys')
  assert.equal(journeyListEmpty(baseFilters({ hideSoldOut: true })).title, 'No journeys match these filters')
  assert.equal(journeyFiltersActive(baseFilters()), false)
  assert.equal(journeyFiltersActive(baseFilters({ sort: 'fare' })), true)
  assert.equal(journeyFiltersActive(baseFilters({ after: '18:00' })), true)
})

test('the popup lists the same sort and filter options as the web search', () => {
  assert.deepEqual(
    JOURNEY_SORTS.map((option) => option.label),
    ['Earliest departure', 'Shortest journey', 'Lowest fare'],
  )
  assert.deepEqual(
    JOURNEY_FILTERS.map((option) => option.label),
    ['All', 'Direct Arrival', 'Interchange'],
  )
  assert.equal(DIRECT_TRAINS_ONLY, 'Direct trains only')
  assert.deepEqual(
    JOURNEY_CHECKBOXES.map((option) => option.label),
    ['Hide departed trains', 'Hide sold-out trains'],
  )
  assert.deepEqual(
    LEAVING_AFTER.map((option) => option.label),
    ['Any time', '06:00', '09:00', '12:00', '15:00', '18:00', '21:00'],
  )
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

  const withContact = bookingRequest(['Ada Lovelace'], [{ scheduleId: 7, boardStationId: 1, alightStationId: 3, seats: ['02A'] }], {
    email: 'ada@example.com',
    phone: '',
  })
  assert.equal(withContact.contact_email, 'ada@example.com')
  assert.equal(withContact.contact_phone, null)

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

test('bookHref carries a valid party size above 1 and omits single or invalid counts', () => {
  assert.equal(bookHref(direct), '/book/7?board=1&alight=3')
  assert.equal(bookHref(direct, 1), '/book/7?board=1&alight=3')
  assert.equal(bookHref(direct, 0), '/book/7?board=1&alight=3')
  assert.equal(bookHref(direct, 1.5), '/book/7?board=1&alight=3')
  assert.equal(bookHref(direct, 9), '/book/7?board=1&alight=3&passengers=9')
  assert.equal(bookHref(direct, 10), '/book/7?board=1&alight=3')
  assert.equal(bookHref(direct, 2), '/book/7?board=1&alight=3&passengers=2')
  assert.equal(bookHref(transfer, 3), '/book/7?board=1&alight=2&schedule2=8&board2=2&alight2=3&passengers=3')
})
