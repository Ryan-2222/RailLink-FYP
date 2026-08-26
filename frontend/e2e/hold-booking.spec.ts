/**
 * Books a seat in the browser, the way a passenger would.
 *
 * Search, the seat map, and booking all run the lazy hold expiry. A fresh
 * hold must still show a timer. After the hold is older than 10 minutes
 * (the test moves the row's clock; a person would just wait), reloading the
 * page releases it and the same seat can be chosen again.
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, test, type Page } from '@playwright/test'

const python = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../backend/.venv/bin/python')

function sql(statement: string) {
  execFileSync(python, [
    '-c',
    `
import pymysql
conn = pymysql.connect(host="127.0.0.1", user="railway", password="railway", database="railway")
try:
    with conn.cursor() as cur:
        cur.execute(${JSON.stringify(statement)})
    conn.commit()
finally:
    conn.close()
`,
  ])
}

function freeDemoHolds() {
  sql(
    "UPDATE tickets t JOIN users u ON u.id = t.user_id SET t.status = 'cancelled' WHERE u.email = 'user@example.com' AND t.status = 'reserved'",
  )
}

function ageHold(ref: string) {
  if (!/^RL-[0-9A-F]+$/.test(ref)) throw new Error(`unexpected booking ref ${ref}`)
  execFileSync(python, [
    '-c',
    `
import pymysql
ref = ${JSON.stringify(ref)}
conn = pymysql.connect(host="127.0.0.1", user="railway", password="railway", database="railway")
try:
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE tickets SET created_at = DATE_SUB(NOW(), INTERVAL 11 MINUTE) WHERE booking_ref = %s",
            (ref,),
        )
    conn.commit()
finally:
    conn.close()
`,
  ])
}

async function signIn(page: Page) {
  await page.goto('/')
  await page.getByRole('link', { name: 'Sign in' }).click()
  await page.getByLabel('Email').fill('user@example.com')
  await page.getByLabel('Password').fill('user12345')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('button', { name: 'Search trains' })).toBeVisible()
}

async function searchTomorrow(page: Page) {
  await page.goto('/')
  await page.getByLabel('From', { exact: true }).selectOption('HKW')
  await page.getByLabel('To', { exact: true }).selectOption('GZS')
  await page.getByText('Tomorrow', { exact: true }).click()
  await page.getByRole('button', { name: 'Search trains' }).click()
  await expect(page.getByRole('heading', { name: /G6531/ })).toBeVisible()
  await page.getByRole('link', { name: 'Select' }).click()
}

async function holdSeat(page: Page, seatNo: string) {
  await page.getByLabel('Passenger 1 full name').fill('Ada Wong')
  await page.getByRole('button', { name: 'Continue to seats' }).click()
  const seat = page.getByRole('checkbox', { name: new RegExp(`Seat ${seatNo},.*available`) })
  await expect(seat).toBeVisible()
  await seat.click()
  await page.getByRole('button', { name: /Hold seat for \d+ min/ }).click()
  await page.waitForURL(/\/checkout\/RL-/)
  return page.url().split('/').pop()!
}

test('a held seat stays on the timer, then goes back on sale after the window', async ({ page }) => {
  freeDemoHolds()
  await signIn(page)
  await searchTomorrow(page)

  // 01A is on every seeded train. The seat map loads after the passenger step.
  const ref = await holdSeat(page, '01A')

  await expect(page.getByRole('heading', { name: 'Seats held for you' })).toBeVisible()
  await expect(page.getByRole('timer')).not.toHaveText('00:00')
  await expect(page.getByText(`Booking reference ${ref}`)).toBeVisible()

  ageHold(ref)
  await page.reload()
  await expect(page.getByRole('alert').getByText('This hold has ended')).toBeVisible()

  await searchTomorrow(page)
  const again = await holdSeat(page, '01A')
  await expect(page.getByRole('heading', { name: 'Seats held for you' })).toBeVisible()
  await expect(page.getByText(`Booking reference ${again}`)).toBeVisible()

  await page.getByRole('button', { name: 'Cancel and release seats' }).click()
  await page.getByRole('button', { name: 'Release seats', exact: true }).click()
  await expect(page.getByText('Your hold was cancelled and the seats released.')).toBeVisible()
})
