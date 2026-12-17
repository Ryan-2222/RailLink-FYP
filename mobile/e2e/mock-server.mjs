/**
 * A tiny stand-in for the FastAPI app so Playwright can click through the
 * phone UI. It is not the real server: no database, no Stripe, no signature.
 * The ticket code it returns is shaped like the Ed25519 code the API issues.
 */
import { Buffer } from 'node:buffer'
import { createServer } from 'node:http'

const PORT = 8099
const HKW_NAME = 'Hong Kong West Kowloon'
const stations = [
  { id: 1, code: 'HKW', name: HKW_NAME },
  { id: 2, code: 'FTN', name: 'Futian' },
  { id: 3, code: 'GZS', name: 'GuangZhouNan' },
]
const stops = [
  { id: 11, seq: 0, station_id: 1, station_code: 'HKW', station_name: HKW_NAME, arrive_at: null, depart_at: 'T23:10:00', fare_from_origin: '0.00' },
  { id: 12, seq: 1, station_id: 2, station_code: 'FTN', station_name: 'Futian', arrive_at: 'T23:25:00', depart_at: 'T23:28:00', fare_from_origin: '50.00' },
  { id: 13, seq: 2, station_id: 3, station_code: 'GZS', station_name: 'GuangZhouNan', arrive_at: 'T23:50:00', depart_at: null, fare_from_origin: '120.00' },
]

const seedUsers = [
  { id: 1, email: 'user@example.com', password: 'user12345', is_admin: false },
  { id: 2, email: 'admin@example.com', password: 'admin123', is_admin: true },
]

let users = structuredClone(seedUsers)
let nextUser = 3
let nextTicket = 1
let nextPassenger = 1
// The fixture has one schedule. Carry its selected service date through checkout.
let serviceDate
let bookings = []
let passengers = []
let favourites = []
let idempotency = new Map()
let sessions = new Map()
let log = []

function reset() {
  users = structuredClone(seedUsers)
  nextUser = 3
  nextTicket = 1
  nextPassenger = 1
  serviceDate = new Date(Date.now() + 32 * 3600_000).toISOString().slice(0, 10) // Tomorrow in Hong Kong
  bookings = []
  passengers = []
  favourites = []
  idempotency = new Map()
  sessions = new Map()
  log = []
  // A paid code the gate test can type. It is not one of the UI bookings.
  sessions.set('RAILLINK:2:RL-SEED:9:G6531:2026-10-21:03A:seeded', {
    result: 'paid',
    ticket: ticketJson({
      id: 9,
      booking_ref: 'RL-SEED',
      seat_no: '03A',
      seat_class: 'standard',
      passenger_name: 'Seed Passenger',
      status: 'paid',
      fare: '70.00',
      ticket_code: 'RAILLINK:2:RL-SEED:9:G6531:2026-10-21:03A:seeded',
      service_date: '2026-10-21',
    }),
  })
}

function ticketJson(fields) {
  return {
    id: fields.id,
    schedule_id: 7,
    train_code: 'G6531',
    service_date: fields.service_date,
    seat_no: fields.seat_no,
    seat_class: fields.seat_class,
    passenger_name: fields.passenger_name,
    origin: fields.origin ?? 'Futian',
    destination: fields.destination ?? 'GuangZhouNan',
    depart_at: fields.depart_at ?? `${fields.service_date}T23:28:00`,
    arrive_at: fields.arrive_at ?? `${fields.service_date}T23:50:00`,
    fare: fields.fare,
    status: fields.status,
    booking_ref: fields.booking_ref,
    ticket_code: fields.ticket_code,
    user_id: fields.user_id ?? 1,
    user_email: fields.user_email ?? 'user@example.com',
    created_at: new Date().toISOString(),
  }
}

function tokenFor(user) {
  const head = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(
    JSON.stringify({
      sub: String(user.id),
      email: user.email,
      is_admin: user.is_admin,
      exp: Math.floor(Date.now() / 1000) + 60 * 60,
    }),
  ).toString('base64url')
  return `${head}.${body}.sig`
}

function userFrom(req) {
  const header = req.headers.authorization ?? ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (!token) return null
  try {
    const json = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString())
    if (json.exp * 1000 <= Date.now()) return null
    return users.find((user) => user.id === Number(json.sub)) ?? null
  } catch {
    return null
  }
}

function seatPlan() {
  return [
    ['01A', 'business'],
    ['01C', 'business'],
    ['01F', 'business'],
    ['02A', 'standard'],
    ['02B', 'standard'],
    ['02C', 'standard'],
    ['02D', 'standard'],
    ['02F', 'standard'],
  ]
}

const HKW_ALIASES = new Set([
  'hkw',
  'xijiulong',
  'xianggangxijiulong',
  'west kowloon',
  'hong kong west kowloon',
  'hong kong west kowloon station',
  '西九龍',
  '西九龙',
  '香港西九龍',
  '香港西九龙',
  '西九',
])

function stationBy(value) {
  const text = String(value ?? '').trim().toLowerCase()
  if (HKW_ALIASES.has(text)) return stations.find((station) => station.code === 'HKW')
  return stations.find((station) => station.code.toLowerCase() === text || station.name.toLowerCase() === text)
}

function schedule(date) {
  return {
    id: 7,
    train_id: 1,
    train_code: 'G6531',
    service_date: date,
    origin: stations[0].name,
    destination: stations[2].name,
    depart_at: `${date}T23:10:00`,
    arrive_at: `${date}T23:50:00`,
    stops: stops.map((stop) => ({
      ...stop,
      arrive_at: stop.arrive_at ? `${date}${stop.arrive_at}` : null,
      depart_at: stop.depart_at ? `${date}${stop.depart_at}` : null,
    })),
  }
}

function overlaps(aBoard, aAlight, bBoard, bAlight) {
  return aBoard < bAlight && bBoard < aAlight
}

function takenSeats(boardSeq, alightSeq) {
  const taken = new Set(['01A'])
  for (const booking of bookings) {
    if (booking.status !== 'reserved' && booking.status !== 'paid') continue
    const board = stops.find((stop) => stop.station_id === booking.board)
    const alight = stops.find((stop) => stop.station_id === booking.alight)
    if (!board || !alight) continue
    if (!overlaps(board.seq, alight.seq, boardSeq, alightSeq)) continue
    for (const ticket of booking.tickets) taken.add(ticket.seat_no)
  }
  return taken
}

function markPaid(booking) {
  booking.status = 'paid'
  for (const ticket of booking.tickets) {
    if (ticket.status === 'reserved' || ticket.status === 'paid') {
      ticket.status = 'paid'
      ticket.ticket_code =
        ticket.ticket_code || `RAILLINK:2:${booking.ref}:${ticket.id}:G6531:${ticket.service_date}:${ticket.seat_no}:signed`
    }
  }
}

function publicBooking(booking) {
  const statuses = new Set(booking.tickets.map((ticket) => ticket.status))
  const total = booking.tickets.reduce((sum, ticket) => sum + Number(ticket.fare), 0).toFixed(2)
  const paid = statuses.size === 1 && booking.tickets[0].status === 'paid'
  return {
    booking_ref: booking.ref,
    status: statuses.size === 1 ? booking.tickets[0].status : 'mixed',
    total_fare: total,
    tickets: booking.tickets,
    hold_expires_at: booking.status === 'reserved' ? booking.hold_expires_at : null,
    refund_available: paid ? total : null,
    refund_amount: booking.refund_amount ?? null,
    refund_id: booking.refund_id ?? null,
    refund_unavailable_reason: null,
  }
}

function send(res, status, body) {
  const raw = body === undefined ? '' : JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
    'access-control-expose-headers': '*',
  })
  res.end(raw)
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch {
    return {}
  }
}

reset()

const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    send(res, 204)
    return
  }
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`)
  const path = url.pathname
  if (path !== '/__test/log') {
    log.push({
      method: req.method,
      path,
      idempotencyKey: req.headers['idempotency-key'] ?? null,
    })
  }
  try {
    await route(req, res, url, path)
  } catch (error) {
    send(res, 500, { detail: error instanceof Error ? error.message : 'mock failed' })
  }
})

async function route(req, res, url, path) {
  if (req.method === 'POST' && path === '/__test/reset') {
    reset()
    send(res, 200, { ok: true })
    return
  }
  if (req.method === 'GET' && path === '/__test/log') {
    send(res, 200, log)
    return
  }
  if (req.method === 'GET' && path === '/time') {
    send(res, 200, { server_time: new Date().toISOString() })
    return
  }
  if (req.method === 'GET' && path === '/stripe') {
    const back = url.searchParams.get('return') ?? 'http://127.0.0.1:8081/'
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>Stripe test</title><p>Stripe sandbox. No real charge.</p><p><a href="${back}">Return to RailLink</a></p><script>location.replace(${JSON.stringify(back)})</script>`)
    return
  }
  if (req.method === 'POST' && path === '/auth/login') {
    const body = await readBody(req)
    const user = users.find((item) => item.email === String(body.email ?? '').toLowerCase() && item.password === body.password)
    if (!user) return send(res, 401, { detail: 'Invalid email or password' })
    return send(res, 200, { access_token: tokenFor(user), token_type: 'bearer' })
  }
  if (req.method === 'POST' && path === '/auth/register') {
    const body = await readBody(req)
    const email = String(body.email ?? '').toLowerCase()
    if (users.some((user) => user.email === email)) return send(res, 409, { detail: 'Email already registered' })
    const user = { id: nextUser++, email, password: String(body.password ?? ''), is_admin: false }
    users.push(user)
    return send(res, 201, { id: user.id, email: user.email, is_admin: false })
  }
  if (req.method === 'GET' && path === '/stations') return send(res, 200, stations)
  if (req.method === 'GET' && path === '/traffic') {
    return send(res, 200, {
      search_cache: false,
      async_booking: false,
      waiting_room: false,
      waiting_room_max_active: 50,
      waiting_room_fail_open: true,
      redis_ok: true,
    })
  }

  const user = userFrom(req)
  if (req.method === 'GET' && (path === '/schedules/search' || path === '/journeys/search')) {
    const origin = stationBy(url.searchParams.get('origin'))
    const destination = stationBy(url.searchParams.get('destination'))
    const date = url.searchParams.get('date') || serviceDate
    if (!origin || !destination || origin.id === destination.id) return send(res, 200, [])
    const board = stops.find((stop) => stop.station_id === origin.id)
    const alight = stops.find((stop) => stop.station_id === destination.id)
    if (!board || !alight || board.seq >= alight.seq) return send(res, 200, [])
    serviceDate = date
    const taken = takenSeats(board.seq, alight.seq)
    const fare = (Number(alight.fare_from_origin) - Number(board.fare_from_origin)).toFixed(2)
    const depart_at = `${date}${board.depart_at ?? board.arrive_at}`
    const arrive_at = `${date}${alight.arrive_at ?? alight.depart_at}`
    const segment = {
      schedule_id: 7,
      train_code: 'G6531',
      service_date: date,
      board_station_id: origin.id,
      alight_station_id: destination.id,
      origin: origin.name,
      destination: destination.name,
      depart_at,
      arrive_at,
      fare,
      path: `${HKW_NAME} - Futian - GuangZhouNan`,
      remaining_seats: seatPlan().length - taken.size,
    }
    if (path === '/journeys/search') {
      return send(res, 200, [
        {
          changes: 0,
          service_date: date,
          origin: origin.name,
          destination: destination.name,
          depart_at,
          arrive_at,
          duration_minutes: 40,
          fare,
          interchange: null,
          wait_minutes: null,
          legs: [segment],
        },
      ])
    }
    return send(res, 200, [segment])
  }
  if (req.method === 'GET' && path === '/schedules/7') {
    return send(res, 200, schedule(url.searchParams.get('date') || serviceDate))
  }
  if (req.method === 'GET' && path === '/schedules/7/seats') {
    const board = stops.find((stop) => stop.station_id === Number(url.searchParams.get('board_station_id')))
    const alight = stops.find((stop) => stop.station_id === Number(url.searchParams.get('alight_station_id')))
    const taken = board && alight ? takenSeats(board.seq, alight.seq) : new Set(['01A'])
    return send(res, 200, {
      schedule_id: 7,
      train_code: 'G6531',
      capacity: seatPlan().length,
      seats: seatPlan().map(([seat_no, seat_class]) => ({ seat_no, seat_class, taken: taken.has(seat_no) })),
    })
  }

  if (!user) return send(res, 401, { detail: 'Not authenticated' })

  if (req.method === 'GET' && path === '/auth/me') {
    return send(res, 200, { id: user.id, email: user.email, is_admin: user.is_admin })
  }
  if (req.method === 'GET' && path === '/me/passengers') {
    return send(res, 200, passengers.filter((item) => item.user_id === user.id))
  }
  if (req.method === 'POST' && path === '/me/passengers') {
    const body = await readBody(req)
    const name = String(body.name ?? '').trim()
    const existing = passengers.find((item) => item.user_id === user.id && item.name.toLowerCase() === name.toLowerCase())
    if (existing) return send(res, 200, existing)
    const created = { id: nextPassenger++, user_id: user.id, name }
    passengers.push(created)
    return send(res, 201, created)
  }
  const delPassenger = path.match(/^\/me\/passengers\/(\d+)$/)
  if (req.method === 'DELETE' && delPassenger) {
    const id = Number(delPassenger[1])
    passengers = passengers.filter((item) => !(item.user_id === user.id && item.id === id))
    return send(res, 204)
  }
  if (req.method === 'GET' && path === '/me/favourites') {
    return send(res, 200, favourites.filter((item) => item.user_id === user.id))
  }
  if (req.method === 'PUT' && path === '/me/favourites') {
    const body = await readBody(req)
    const entry = {
      user_id: user.id,
      train_code: String(body.train_code ?? ''),
      origin: String(body.origin ?? ''),
      destination: String(body.destination ?? ''),
    }
    if (!favourites.some((item) => item.user_id === user.id && item.train_code === entry.train_code && item.origin === entry.origin && item.destination === entry.destination)) {
      favourites.push(entry)
    }
    return send(res, 200, entry)
  }
  if (req.method === 'DELETE' && path === '/me/favourites') {
    const body = await readBody(req)
    favourites = favourites.filter(
      (item) =>
        !(
          item.user_id === user.id &&
          item.train_code === String(body.train_code ?? '') &&
          item.origin === String(body.origin ?? '') &&
          item.destination === String(body.destination ?? '')
        ),
    )
    return send(res, 204)
  }
  if (req.method === 'GET' && path === '/bookings') {
    return send(res, 200, bookings.filter((booking) => booking.userId === user.id).map(publicBooking))
  }
  if (req.method === 'POST' && path === '/bookings') {
    const key = req.headers['idempotency-key']
    if (key && idempotency.has(key)) return send(res, 201, idempotency.get(key))
    const body = await readBody(req)
    const names = body.passenger_names ?? []
    const seats = (body.seat_nos ?? []).map((seat) => String(seat).toUpperCase())
    if (names.length !== seats.length || names.length === 0) return send(res, 400, { detail: 'seat_nos and passenger_names must be the same length' })
    const board = stops.find((stop) => stop.station_id === body.board_station_id)
    const alight = stops.find((stop) => stop.station_id === body.alight_station_id)
    if (!board || !alight || board.seq >= alight.seq) return send(res, 400, { detail: 'Boarding station must come before the alighting station' })
    const taken = takenSeats(board.seq, alight.seq)
    const conflicts = seats.filter((seat) => taken.has(seat))
    if (conflicts.length) return send(res, 409, { detail: `Seats already taken on this part of the journey: ${conflicts.map((seat) => `'${seat}'`).join(', ')}` })
    const date = serviceDate
    const fare = (Number(alight.fare_from_origin) - Number(board.fare_from_origin)).toFixed(2)
    const ref = `RL-${Math.random().toString(16).slice(2, 8).toUpperCase()}`
    const tickets = seats.map((seat, index) => {
      const seatClass = seatPlan().find((item) => item[0] === seat)?.[1] ?? 'standard'
      return ticketJson({
        id: nextTicket++,
        booking_ref: ref,
        seat_no: seat,
        seat_class: seatClass,
        passenger_name: String(names[index]).trim(),
        status: 'reserved',
        fare,
        ticket_code: null,
        service_date: date,
        origin: board.station_name,
        destination: alight.station_name,
        depart_at: `${date}${board.depart_at ?? board.arrive_at}`,
        arrive_at: `${date}${alight.arrive_at ?? alight.depart_at}`,
        user_id: user.id,
        user_email: user.email,
      })
    })
    const booking = {
      ref,
      userId: user.id,
      board: board.station_id,
      alight: alight.station_id,
      status: 'reserved',
      hold_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      tickets,
    }
    bookings.unshift(booking)
    const payload = publicBooking(booking)
    if (key) idempotency.set(key, payload)
    return send(res, 201, payload)
  }

  const cancel = path.match(/^\/bookings\/([^/]+)\/cancel$/)
  if (req.method === 'POST' && cancel) {
    const booking = bookings.find((item) => item.ref === decodeURIComponent(cancel[1]) && item.userId === user.id)
    if (!booking) return send(res, 404, { detail: 'Booking not found' })
    const unpaidOnly = url.searchParams.get('unpaid_only') === 'true'
    if (booking.tickets.some((ticket) => ticket.status === 'paid')) {
      if (unpaidOnly) return send(res, 400, { detail: 'Paid bookings require a refund request' })
      booking.refund_amount = booking.tickets.reduce((sum, ticket) => sum + Number(ticket.fare), 0).toFixed(2)
      booking.refund_id = `re_mock_${booking.ref}`
    }
    booking.status = 'cancelled'
    for (const ticket of booking.tickets) {
      if (ticket.status === 'reserved' || ticket.status === 'paid') ticket.status = 'cancelled'
    }
    return send(res, 200, publicBooking(booking))
  }

  const checkout = path.match(/^\/bookings\/([^/]+)\/checkout$/)
  if (req.method === 'POST' && checkout) {
    const ref = decodeURIComponent(checkout[1])
    const booking = bookings.find((item) => item.ref === ref && item.userId === user.id)
    if (!booking) return send(res, 404, { detail: 'Booking not found' })
    if (booking.status === 'cancelled') return send(res, 400, { detail: 'Cannot pay a cancelled booking' })
    const base = (url.searchParams.get('return_base') || 'http://127.0.0.1:8081').replace(/\/$/, '')
    const sessionId = `cs_test_${ref}`
    booking.sessionId = sessionId
    const back = `${base}/checkout/${ref}?session_id=${sessionId}`
    return send(res, 200, {
      url: `http://127.0.0.1:${PORT}/stripe?return=${encodeURIComponent(back)}`,
      session_id: sessionId,
    })
  }

  const reconcile = path.match(/^\/bookings\/([^/]+)\/reconcile$/)
  if (req.method === 'POST' && reconcile) {
    const ref = decodeURIComponent(reconcile[1])
    const booking = bookings.find((item) => item.ref === ref && item.userId === user.id)
    if (!booking) return send(res, 404, { detail: 'Booking not found' })
    if (booking.tickets.every((ticket) => ticket.status === 'paid')) return send(res, 200, publicBooking(booking))
    const body = await readBody(req)
    if (body.session_id && body.session_id !== booking.sessionId) {
      return send(res, 400, { detail: 'This payment is for a different booking' })
    }
    if (!booking.sessionId) return send(res, 409, { detail: 'Stripe has no succeeded payment for this booking yet' })
    if (booking.status === 'cancelled') {
      return send(res, 409, { detail: 'The hold ended before payment finished, so the test charge was refunded.' })
    }
    markPaid(booking)
    return send(res, 200, publicBooking(booking))
  }

  const confirm = path.match(/^\/bookings\/([^/]+)\/confirm$/)
  if (req.method === 'POST' && confirm) {
    const ref = decodeURIComponent(confirm[1])
    const booking = bookings.find((item) => item.ref === ref && item.userId === user.id)
    if (!booking) return send(res, 404, { detail: 'Booking not found' })
    const body = await readBody(req)
    if (body.session_id !== booking.sessionId) return send(res, 400, { detail: 'This payment is for a different booking' })
    if (booking.status === 'cancelled') return send(res, 409, { detail: 'The hold ended before payment finished, so the test charge was refunded.' })
    markPaid(booking)
    return send(res, 200, publicBooking(booking))
  }

  if (req.method === 'POST' && path === '/admin/tickets/scan') {
    if (!user.is_admin) return send(res, 403, { detail: 'Admin only' })
    const body = await readBody(req)
    const code = String(body.code ?? '').trim()
    const known = sessions.get(code)
    const owned = bookings.flatMap((booking) => booking.tickets).find((ticket) => ticket.ticket_code === code)
    const ticket = known?.ticket ?? owned
    if (!ticket) return send(res, 404, { detail: 'No ticket matches this code' })
    if (ticket.status === 'used' || known?.result === 'used') {
      if (known) known.result = 'used'
      ticket.status = 'used'
      return send(res, 200, { result: 'already_used', ticket })
    }
    if (ticket.status !== 'paid') return send(res, 409, { detail: 'This ticket has not been paid' })
    ticket.status = 'used'
    if (known) known.result = 'used'
    else sessions.set(code, { result: 'used', ticket })
    return send(res, 200, { result: 'admitted', ticket })
  }

  send(res, 404, { detail: `No mock route for ${req.method} ${path}` })
}

server.listen(PORT, '127.0.0.1')
