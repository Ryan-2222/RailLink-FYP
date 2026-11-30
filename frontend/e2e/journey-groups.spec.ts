import { expect, test, type Page } from '@playwright/test'

/**
 * Hong Kong West Kowloon → GuangZhouNan on the seeded timetable is one direct
 * train (G6531) and three one-change journeys. Two or more changes are not
 * planned by search, so that section is checked with a stubbed response.
 */

function daysFromToday(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

async function sectionTitles(page: Page): Promise<string[]> {
  return page.locator('section[aria-labelledby] h2').evaluateAll((headings) =>
    headings.map((heading) => heading.textContent?.trim() ?? ''),
  )
}

test('direct journeys are listed before one-change journeys', async ({ page }) => {
  await page.goto(`/results?from=HKW&to=GZS&date=${daysFromToday(1)}`)

  await expect(page.getByRole('heading', { level: 1, name: 'Hong Kong West Kowloon → GuangZhouNan' })).toBeVisible()
  const direct = page.getByRole('region', { name: 'Direct', exact: true })
  const interchange = page.getByRole('region', { name: 'Interchange', exact: true })
  await expect(direct.getByText('No change of train')).toBeVisible()
  await expect(interchange.getByText('One change of train')).toBeVisible()
  await expect(page.getByRole('region', { name: '2+ changes', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '1 change', exact: true })).toHaveCount(0)

  await expect(direct.getByRole('heading', { name: /^Train G6531/ })).toBeVisible()
  await expect(direct.getByText('1 change')).toHaveCount(0)
  await expect(interchange.getByRole('heading', { name: /G8101 \+ G8103/ })).toBeVisible()
  await expect(interchange.getByRole('heading', { name: /G8101 \+ G6531/ })).toBeVisible()
  await expect(interchange.getByRole('heading', { name: /G8111 \+ G8113/ })).toBeVisible()
  await expect(interchange.getByText(/Change at /).first()).toBeVisible()

  const titles = await sectionTitles(page)
  expect(titles.indexOf('Direct')).toBeGreaterThanOrEqual(0)
  expect(titles.indexOf('Direct')).toBeLessThan(titles.indexOf('Interchange'))

  // G8101 leaves at 07:30, before the 08:15 direct, and still sits in the later section.
  const departures = await interchange.getByRole('heading', { level: 3 }).allTextContents()
  const morning = departures.findIndex((text) => text.includes('G8103'))
  const evening = departures.findIndex((text) => text.includes('G8111'))
  expect(morning).toBeGreaterThanOrEqual(0)
  expect(evening).toBeGreaterThan(morning)
})

test('sort and direct-only stay inside the result sections', async ({ page }) => {
  await page.goto(`/results?from=HKW&to=GZS&date=${daysFromToday(1)}`)
  const direct = page.getByRole('region', { name: 'Direct', exact: true })
  const interchange = page.getByRole('region', { name: 'Interchange', exact: true })
  await expect(direct.getByRole('heading', { name: /^Train G6531/ })).toBeVisible()

  await page.getByRole('radio', { name: 'Shortest journey' }).check()
  await expect(direct.getByRole('heading', { name: /^Train G6531/ })).toBeVisible()
  const shortest = await interchange.getByRole('heading', { level: 3 }).allTextContents()
  const quicker = shortest.findIndex((text) => text.includes('G8103'))
  const longer = shortest.findIndex((text) => text.includes('G8101') && text.includes('G6531'))
  expect(quicker).toBeGreaterThanOrEqual(0)
  expect(longer).toBeGreaterThan(quicker)
  expect((await sectionTitles(page)).indexOf('Direct')).toBeLessThan((await sectionTitles(page)).indexOf('Interchange'))

  await page.getByRole('radio', { name: 'Lowest fare' }).check()
  await expect(page.getByRole('region', { name: 'Direct', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Interchange', exact: true })).toBeVisible()
  expect((await sectionTitles(page)).indexOf('Direct')).toBeLessThan((await sectionTitles(page)).indexOf('Interchange'))

  await page.getByRole('checkbox', { name: 'Direct trains only' }).check()
  await expect(page.getByRole('heading', { name: /^Train G6531/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: /G8101/ })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Interchange', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '2+ changes', exact: true })).toHaveCount(0)
  await expect(page.getByText(/hidden by filters/)).toBeVisible()

  await page.getByRole('button', { name: 'Reset' }).click()
  await page.getByLabel('Leaving after').selectOption('18:00')
  await expect(page.getByRole('heading', { name: /G8111 \+ G8113/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: /^Train G6531/ })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: /G8103/ })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Direct', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Interchange', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '2+ changes', exact: true })).toHaveCount(0)
})

interface SampleLeg {
  schedule_id: number
  train_code: string
  depart_at: string
  arrive_at: string
  origin: string
  destination: string
  fare: string
}

function sampleOffers(date: string, includeMulti: boolean) {
  const ride = (changes: number, fare: string, legs: SampleLeg[]) => ({
    changes,
    service_date: date,
    origin: 'Hong Kong West Kowloon',
    destination: 'GuangZhouNan',
    depart_at: legs[0].depart_at,
    arrive_at: legs[legs.length - 1].arrive_at,
    duration_minutes: 0,
    fare,
    interchange: changes > 0 ? 'ShenZhenbei' : null,
    wait_minutes: changes > 0 ? 20 : null,
    legs: legs.map((leg) => ({
      ...leg,
      service_date: date,
      board_station_id: 1,
      alight_station_id: 5,
      path: `${leg.origin} → ${leg.destination}`,
      remaining_seats: 12,
    })),
  })
  const at = (time: string) => `${date}T${time}:00`
  const offers = [
    ride(0, '300.00', [
      {
        schedule_id: 1,
        train_code: 'G1001',
        depart_at: at('10:00'),
        arrive_at: at('11:00'),
        origin: 'Hong Kong West Kowloon',
        destination: 'GuangZhouNan',
        fare: '300.00',
      },
    ]),
    ride(1, '200.00', [
      {
        schedule_id: 2,
        train_code: 'G2001',
        depart_at: at('08:00'),
        arrive_at: at('09:00'),
        origin: 'Hong Kong West Kowloon',
        destination: 'ShenZhenbei',
        fare: '80.00',
      },
      {
        schedule_id: 3,
        train_code: 'G2002',
        depart_at: at('09:20'),
        arrive_at: at('10:00'),
        origin: 'ShenZhenbei',
        destination: 'GuangZhouNan',
        fare: '120.00',
      },
    ]),
    ride(1, '250.00', [
      {
        schedule_id: 4,
        train_code: 'G3001',
        depart_at: at('09:00'),
        arrive_at: at('09:40'),
        origin: 'Hong Kong West Kowloon',
        destination: 'ShenZhenbei',
        fare: '80.00',
      },
      {
        schedule_id: 5,
        train_code: 'G3002',
        depart_at: at('10:00'),
        arrive_at: at('10:30'),
        origin: 'ShenZhenbei',
        destination: 'GuangZhouNan',
        fare: '170.00',
      },
    ]),
  ]
  if (includeMulti) {
    offers.push(
      ride(2, '100.00', [
        {
          schedule_id: 6,
          train_code: 'G4001',
          depart_at: at('07:00'),
          arrive_at: at('08:00'),
          origin: 'Hong Kong West Kowloon',
          destination: 'Futian',
          fare: '40.00',
        },
        {
          schedule_id: 7,
          train_code: 'G4002',
          depart_at: at('08:20'),
          arrive_at: at('09:20'),
          origin: 'Futian',
          destination: 'Humen',
          fare: '30.00',
        },
        {
          schedule_id: 8,
          train_code: 'G4003',
          depart_at: at('09:40'),
          arrive_at: at('12:00'),
          origin: 'Humen',
          destination: 'GuangZhouNan',
          fare: '30.00',
        },
      ]),
    )
  }
  return offers
}

test('a two-or-more-changes section appears only when those journeys exist', async ({ page }) => {
  const multiDate = daysFromToday(2)
  const singleDate = daysFromToday(3)
  await page.route('**/api/journeys/search**', async (route) => {
    const date = new URL(route.request().url()).searchParams.get('date') ?? multiDate
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(sampleOffers(date, date === multiDate)),
    })
  })

  await page.goto(`/results?from=HKW&to=GZS&date=${multiDate}`)
  const direct = page.getByRole('region', { name: 'Direct', exact: true })
  const one = page.getByRole('region', { name: '1 change', exact: true })
  const multi = page.getByRole('region', { name: '2+ changes', exact: true })
  await expect(direct.getByRole('heading', { name: /Train G1001/ })).toBeVisible()
  await expect(one.getByText('One change of train')).toBeVisible()
  await expect(multi.getByText('Two or more changes')).toBeVisible()
  await expect(multi.getByRole('heading', { name: /G4001 \+ G4002 \+ G4003/ })).toBeVisible()
  await expect(multi.getByText('2 changes').first()).toBeVisible()
  await expect(page.getByRole('region', { name: 'Interchange', exact: true })).toHaveCount(0)
  await expect(direct).toContainText('10:00')
  await expect(multi).toContainText('07:00')

  let titles = await sectionTitles(page)
  expect(titles.indexOf('Direct')).toBeLessThan(titles.indexOf('1 change'))
  expect(titles.indexOf('1 change')).toBeLessThan(titles.indexOf('2+ changes'))

  await page.getByRole('radio', { name: 'Shortest journey' }).check()
  const byDuration = await one.getByRole('heading', { level: 3 }).allTextContents()
  expect(byDuration[0]).toContain('G3001')
  expect(byDuration[1]).toContain('G2001')
  titles = await sectionTitles(page)
  expect(titles.indexOf('Direct')).toBeLessThan(titles.indexOf('1 change'))
  expect(titles.indexOf('1 change')).toBeLessThan(titles.indexOf('2+ changes'))

  await page.getByRole('radio', { name: 'Lowest fare' }).check()
  const byFare = await one.getByRole('heading', { level: 3 }).allTextContents()
  expect(byFare[0]).toContain('G2001')
  expect(byFare[1]).toContain('G3001')
  await expect(multi.getByRole('heading', { name: /G4001/ })).toBeVisible()
  titles = await sectionTitles(page)
  expect(titles.indexOf('2+ changes')).toBeGreaterThan(titles.indexOf('Direct'))

  await page.getByRole('checkbox', { name: 'Direct trains only' }).check()
  await expect(page.getByRole('region', { name: 'Direct', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: '1 change', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '2+ changes', exact: true })).toHaveCount(0)
  await expect(page.getByText(/1 journey found/)).toBeVisible()

  await page.goto(`/results?from=HKW&to=GZS&date=${singleDate}`)
  await expect(page.getByRole('region', { name: 'Direct', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Interchange', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Interchange', exact: true }).getByRole('article')).toHaveCount(2)
  await expect(page.getByRole('region', { name: '1 change', exact: true })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '2+ changes', exact: true })).toHaveCount(0)
})
