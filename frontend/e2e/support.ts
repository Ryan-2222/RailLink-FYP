import { expect, type APIRequestContext, type APIResponse, type Page } from '@playwright/test'

const API = 'http://127.0.0.1:8000'

interface WaitingRoomPass {
  admitted: boolean
  token: string | null
  bypass?: boolean
}

/**
 * The passenger box opens a stepper. The form starts at 1. Zero is allowed
 * in the stepper, but Search trains will not leave the page.
 */
export async function choosePassengers(page: Page, count: number) {
  await page.getByRole('button', { name: /^Passengers,/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Passengers' })
  await expect(dialog).toBeVisible()
  const shown = dialog.getByRole('status', { name: 'Passenger count' })
  const read = async () => Number((await shown.innerText()).trim())
  let current = await read()
  while (current < count) {
    await dialog.getByRole('button', { name: 'More passengers' }).click()
    current = await read()
  }
  while (current > count) {
    await dialog.getByRole('button', { name: 'Fewer passengers' }).click()
    current = await read()
  }
  await expect(shown).toHaveText(String(count))
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
}

/**
 * The From and To fields are a StationCombobox: a text input with a listbox,
 * not a native select. Type enough of the station name, or an older alias
 * such as XiJiu for Hong Kong West Kowloon, to filter the list, then
 * choose the option the way a passenger would.
 */
export async function chooseStation(page: Page, label: 'From' | 'To', query: string, option: RegExp) {
  const box = page.getByRole('combobox', { name: label, exact: true })
  await box.fill(query)
  await page.getByRole('option', { name: option }).click()
  await expect(box).toHaveValue(option)
}

/**
 * A pass left in this tab would skip the waiting room, but the server drops
 * the pass when the booking is accepted. Clear it on each load so the next
 * booking joins the queue again.
 */
export async function resetAdmission(page: Page) {
  await page.addInitScript(() => {
    sessionStorage.removeItem('raillink.admission')
  })
}

/**
 * The book page shows the waiting room when that feature is on. Join and
 * wait to be admitted, the same steps as the production page. When the room
 * is off, the passenger form is already there.
 */
export async function passWaitingRoom(page: Page) {
  const room = page.getByRole('heading', { name: 'Waiting room' })
  const passenger = page.getByLabel('Passenger 1 full name')
  await expect(room.or(passenger)).toBeVisible()
  if (!(await room.isVisible())) return
  await page.getByRole('button', { name: 'Join the queue' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'You are in' })).toBeVisible({ timeout: 45_000 })
  await page.getByRole('button', { name: 'Choose passengers' }).click()
  await expect(passenger).toBeVisible()
}

/**
 * POST /bookings returns 403 until this user holds a waiting-room pass.
 * Join and poll the same routes the web client uses, then send
 * X-Admission-Token. When the room is turned off, the booking goes out
 * with only the login token. A fail-open pass has no token.
 */
export async function admissionHeaders(
  request: APIRequestContext,
  accessToken: string,
): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${accessToken}` }
  const traffic = await readJson<{ waiting_room?: boolean }>(await request.get(`${API}/traffic`))
  if (!traffic.waiting_room) return headers

  let room = await readJson<WaitingRoomPass>(await request.post(`${API}/waiting-room/join`, { headers }))
  const deadline = Date.now() + 45_000
  while (!room.admitted && !room.bypass && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    room = await readJson<WaitingRoomPass>(await request.get(`${API}/waiting-room`, { headers }))
  }
  expect(room.admitted || room.bypass, `still waiting for a booking pass (${JSON.stringify(room)})`).toBeTruthy()
  if (room.token) headers['X-Admission-Token'] = room.token
  return headers
}

async function readJson<T>(response: APIResponse): Promise<T> {
  const text = await response.text()
  expect(response.ok(), text).toBeTruthy()
  return JSON.parse(text) as T
}
