import type { Locator, Page } from '@playwright/test'
import { PAGE, dialog, expect, test, toast } from './fixtures'
import { addButton, isTable, openNodeSubscriptions, openSubscriptions, pick, row } from './subs'

const edit = (page: Page, who: string) => dialog(page, `Edit ${who}`)
const patches = (page: Page) => {
  const seen: unknown[] = []
  page.on('request', (r) => r.method() === 'PATCH' && r.url().includes('/api/subscriptions/') && seen.push(r.postDataJSON()))
  return seen
}

/** A day some days after today in the person's zone, as a date field holds it. */
function inDays(n: number): string {
  const d = new Date()
  d.setDate(d.getDate() + n)
  const pad = (x: number) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** The Add dialog's end-date field: a button that opens a calendar, holding its day in data-value. */
const endField = (d: Locator, label = 'Expires on') => d.getByLabel(label, { exact: true })

/** The Edit dialog's end-date field, named by its label and the day it shows ("Ends on 13 Jan 2027"); its day is in data-value. */
const endsOn = (d: Locator, label = 'Ends on') => d.getByRole('button', { name: new RegExp(`^${label} `) })

/** The Edit dialog's traffic limit, in gigabytes. */
const limitField = (d: Locator, label = 'Limit') => d.getByLabel(label, { exact: true })

/** The round ∞ button beside a field of the Edit dialog, pressed while the field holds nothing. */
const none = (d: Locator, label: 'No limit' | 'No end date') => d.getByRole('button', { name: label, exact: true })

/** Picks a day on the end-date calendar: opens it, goes on a month at a time to the day, and clicks it. */
async function pickDay(d: Locator, day: string, field = endsOn(d), labels = { calendar: 'Choose a day', next: 'Next month' }) {
  await field.click()
  const cal = d.getByRole('dialog', { name: labels.calendar })
  for (let i = 0; i < 24 && !(await cal.locator(`[data-day="${day}"]`).count()); i += 1) await cal.getByRole('button', { name: labels.next }).click()
  await cal.locator(`[data-day="${day}"]`).click()
  await expect(cal).toHaveCount(0)
}

/** The same day n months on, or that month's last day if it is shorter, as the calendar moves. */
function monthsOn(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate()
  const t = new Date(Date.UTC(y, m - 1 + n, Math.min(d, last)))
  return t.toISOString().slice(0, 10)
}

/** A subscription with no limit and no date: the table's two columns say so, and a card says nothing. */
async function expectNoLimits(page: Page, name: string) {
  const r = row(page, name)
  await expect(r.getByRole('progressbar')).toHaveCount(0)
  if (isTable(page)) {
    await expect(r.getByText('No limit', { exact: true })).toBeVisible()
    await expect(r.getByText('No end date', { exact: true })).toBeVisible()
  } else await expect(r).not.toContainText(/No limit|No end date|days? left|Ended|Ends today/)
}

test('the list has a Traffic limit column and a Days left column, and a card sums both up', async ({ page }) => {
  await openSubscriptions(page)
  const sara = row(page, 'Sara')
  await expect(sara).toContainText('62.0 GB of 100 GB')
  await expect(sara.getByRole('progressbar', { name: 'Traffic limit' })).toHaveAttribute('aria-valuenow', '62')
  // nothing more under the bar: what is left and the end date are not repeated there
  await expect(sara).not.toContainText(/GB left|ends |ended /)
  if (isTable(page)) {
    await expect(page.getByRole('columnheader', { name: 'Traffic limit', exact: true })).toBeVisible()
    await expect(page.getByRole('columnheader', { name: 'Days left', exact: true })).toBeVisible()
    for (const gone of ['Limits', 'Expires', 'Status']) await expect(page.getByRole('columnheader', { name: gone, exact: true })).toHaveCount(0)
    await expect(sara.getByText('41 days', { exact: true })).toBeVisible()
    await expect(sara.getByText(/^\d{1,2} \w{3} 20\d\d$/)).toBeVisible()
  } else await expect(sara.getByText('41 days left', { exact: true })).toBeVisible()
  await expectNoLimits(page, 'Ali')
})

test('the days left warn in the last week, and an end date that passed says Ended', async ({ page, request }) => {
  const at = (days: number) => new Date(Date.now() + days * 86400e3).toISOString()
  expect((await request.patch('/api/subscriptions/2', { headers: PAGE, data: { expiresAt: at(3) } })).ok()).toBe(true)
  expect((await request.patch('/api/subscriptions/4', { headers: PAGE, data: { expiresAt: at(60) } })).ok()).toBe(true)
  await openSubscriptions(page)
  const table = isTable(page)
  const soon = row(page, 'Ali')
  await expect(soon.getByText(table ? '3 days' : '3 days left', { exact: true })).toHaveClass(/text-warning-text/)
  // an end date alone has no bar
  await expect(soon.getByRole('progressbar')).toHaveCount(0)
  if (table) await expect(soon.getByText('No limit', { exact: true })).toBeVisible()
  await expect(row(page, 'Mina').getByText(table ? '60 days' : '60 days left', { exact: true })).not.toHaveClass(/text-warning-text|text-destructive-text/)

  // a day that has passed: the hub refuses to set one, so the list is told of one that ran out
  await page.route('**/api/subscriptions', async (route) => {
    const subs = (await (await route.fetch()).json()) as { id: number }[]
    await route.fulfill({ json: subs.map((x) => (x.id === 2 ? { ...x, expiresAt: at(-2), stopped: 'expired' } : x)) })
  })
  await page.reload()
  await expect(row(page, 'Ali').getByText(table ? 'Ended' : /^Ended \d{1,2} \w{3} 20\d\d$/)).toHaveClass(/text-destructive-text/)
})

test('each row has an Edit button that opens the dialog with what is set', async ({ page }) => {
  await openSubscriptions(page)
  await row(page, 'Sara').getByRole('button', { name: 'Edit Sara', exact: true }).click()
  const d = edit(page, 'Sara')
  await expect(d.getByLabel('Name')).toHaveValue('Sara')
  await expect(limitField(d)).toHaveValue('100')
  await expect(endsOn(d)).toHaveAttribute('data-value', inDays(41))
  await expect(d).toContainText('Used 62.0 GB from 100 GB')
  await expect(d.getByRole('meter', { name: 'Traffic' })).toHaveAttribute('aria-valuenow', '62')
  await expect(d).toContainText('41 days left')
  // the chips add to what is set, and say in their title where that leads
  await expect(d.getByRole('group', { name: 'Add to the limit' }).getByRole('button')).toHaveText(['+10 GB', '+20 GB', '+50 GB', '+100 GB'])
  await expect(d.getByRole('button', { name: '+50 GB' })).toHaveAttribute('title', 'Add 50 GB, to 150 GB')
  await expect(d.getByRole('group', { name: 'Extend the end date' }).getByRole('button')).toHaveText(['+7d', '+30d', '+90d', '+1y'])
  await expect(d.getByRole('button', { name: '+30d' })).toHaveAttribute('title', /^Add 30 days, to \d{1,2} \w{3} 20\d\d$/)
  await expect(none(d, 'No limit')).toHaveAttribute('aria-pressed', 'false')
  await expect(none(d, 'No end date')).toHaveAttribute('aria-pressed', 'false')
  // what the row's menu used to hold is here: resetting the usage, and deleting
  await expect(d.getByRole('button', { name: 'Reset usage', exact: true })).toBeVisible()
  await expect(d.getByRole('button', { name: 'Delete subscription…' })).toBeVisible()
  await d.getByRole('button', { name: 'Cancel' }).click()
  // the row itself has Share and Edit, and no menu
  await expect(row(page, 'Sara').getByRole('button')).toHaveCount(2)
  await expect(page.getByRole('button', { name: /^Actions for/ })).toHaveCount(0)
})

test('a limit below what was used stops the subscription, and a higher one starts it again', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Ali', 'Edit')
  const d = edit(page, 'Ali')
  await expect(limitField(d)).toHaveValue('')
  await expect(none(d, 'No limit')).toHaveAttribute('aria-pressed', 'true')
  await expect(endsOn(d)).toHaveAttribute('data-value', '')
  await expect(d).toContainText('Used 21.0 GB')
  // with no limit there is no bar, and nothing to add to
  await expect(d.getByRole('meter')).toHaveCount(0)
  await expect(d.getByRole('group', { name: 'Add to the limit' })).toHaveCount(0)

  await limitField(d).fill('20')
  // the field says what it was, and the dialog what Save will do
  await expect(d).toContainText('was no limit')
  await expect(d).toContainText('It has already used 21.0 GB, so it stops when you save.')
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/api/subscriptions/2'))
  await d.getByRole('button', { name: 'Save' }).click()
  // only what changed is sent
  expect((await sent).postDataJSON()).toEqual({ trafficLimit: 20_000_000_000 })
  await expect(toast(page, 'Ali saved')).toBeVisible()
  await expect(row(page, 'Ali').locator('[data-status]')).toHaveText('Stopped · limit reached')
  // a stopped subscription is connected nowhere
  await expect(row(page, 'Ali').getByText('connected here')).toHaveCount(0)
  await expect(row(page, 'Ali')).toContainText('21.0 GB of 20.0 GB')
  await expect(row(page, 'Ali').getByRole('progressbar', { name: 'Traffic limit' })).toHaveAttribute('aria-valuenow', '100')

  // the dialog says why it stopped and what starts it again
  await pick(page, 'Ali', 'Edit')
  const again = edit(page, 'Ali')
  await expect(again).toContainText('Stopped: it used all of its 20 GB')
  await expect(again).toContainText('Raise the limit or reset its usage to start it again.')
  await expect(limitField(again)).toHaveValue('20')
  await again.getByRole('group', { name: 'Add to the limit' }).getByRole('button', { name: '+20 GB' }).click()
  await expect(limitField(again)).toHaveValue('40')
  await expect(again).toContainText('was 20 GB')
  await expect(again).toContainText('Ali works again once you save.')
  // Undo puts the field back as it was
  await again.getByRole('button', { name: 'Undo, back to 20 GB' }).click()
  await expect(limitField(again)).toHaveValue('20')
  await again.getByRole('button', { name: '+20 GB' }).click()
  await again.getByRole('button', { name: 'Save' }).click()
  await expect(row(page, 'Ali').locator('[data-status]')).toHaveText('Online on Node 1 · 2 connections')
})

test('the name, the limit and the date go in one save', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Mina', 'Edit')
  const d = edit(page, 'Mina')
  await d.getByLabel('Name').fill('Minoo')
  await limitField(d).fill('25')
  await pickDay(d, inDays(10))
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/api/subscriptions/4'))
  await d.getByRole('button', { name: 'Save' }).click()
  const body = (await sent).postDataJSON() as Record<string, unknown>
  expect(Object.keys(body).sort()).toEqual(['expiresAt', 'name', 'trafficLimit'])
  expect(body).toMatchObject({ name: 'Minoo', trafficLimit: 25_000_000_000 })
  await expect(toast(page, 'Minoo saved')).toBeVisible()
  await expect(row(page, 'Minoo')).toContainText('9.4 GB of 25.0 GB')
  // it ends with its day, ten days on
  await expect(row(page, 'Minoo').getByText(/^10 days( left)?$/)).toBeVisible()
})

test('the limit field takes a comma, and refuses what is not a number above zero without asking the hub', async ({ page }) => {
  await openSubscriptions(page)
  const seen = patches(page)
  await pick(page, 'Ali', 'Edit')
  const d = edit(page, 'Ali')
  for (const bad of ['0', '-3', 'ten', '1e3']) {
    await limitField(d).fill(bad)
    await d.getByRole('button', { name: 'Save' }).click()
    await expect(d.getByText('Enter a number of gigabytes above zero, or leave it empty.')).toBeVisible()
  }
  expect(seen).toEqual([])

  await limitField(d).fill('12,5')
  const sent = page.waitForRequest((r) => r.method() === 'PATCH')
  await d.getByRole('button', { name: 'Save' }).click()
  expect((await sent).postDataJSON()).toEqual({ trafficLimit: 12_500_000_000 })
})

test('the calendar can\'t pick a day that has passed, and a picked day ends at its end', async ({ page }) => {
  await openSubscriptions(page)
  const seen = patches(page)
  await pick(page, 'Mina', 'Edit')
  const d = edit(page, 'Mina')
  await endsOn(d).click()
  const cal = d.getByRole('dialog', { name: 'Choose a day' })
  // it doesn't go back to a month that has passed, so on the first of a month yesterday isn't there at all
  await expect(cal.getByRole('button', { name: 'Previous month' })).toBeDisabled()
  const past = cal.locator(`[data-day="${inDays(-1)}"]`)
  if (await past.count()) {
    await expect(past).toHaveAttribute('aria-disabled', 'true')
    // a click on it does nothing (force: Playwright itself won't click a disabled button)
    await past.click({ force: true })
    await expect(cal).toBeVisible()
    await expect(endsOn(d)).toHaveAttribute('data-value', '')
  }
  // today is still to come: it ends tonight
  await expect(cal.locator(`[data-day="${inDays(0)}"]`)).not.toHaveAttribute('aria-disabled', 'true')
  await expect(cal.locator(`[data-day="${inDays(0)}"]`)).toHaveAttribute('aria-current', 'date')
  await page.keyboard.press('Escape')
  expect(seen).toEqual([])

  const day = inDays(1)
  await pickDay(d, day)
  await expect(endsOn(d)).toHaveAttribute('data-value', day)
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/api/subscriptions/4'))
  await d.getByRole('button', { name: 'Save' }).click()
  const body = (await sent).postDataJSON() as { expiresAt: string }
  expect(Object.keys(body)).toEqual(['expiresAt'])
  const at = new Date(body.expiresAt)
  expect([at.getHours(), at.getMinutes(), at.getSeconds()]).toEqual([23, 59, 59])
  expect(at.getDate()).toBe(Number(day.slice(8)))
  await expect(row(page, 'Mina')).toContainText(/in \d+ (day|days|hours?)/)
})

test('Escape on a month button closes the calendar and not the dialog', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Kian', 'Edit')
  const d = edit(page, 'Kian')
  await limitField(d).fill('7')
  await endsOn(d).click()
  const cal = d.getByRole('dialog', { name: 'Choose a day' })
  await cal.getByRole('button', { name: 'Next month' }).click()
  await page.keyboard.press('Escape')
  await expect(cal).toHaveCount(0)
  await expect(d).toBeVisible()
  await expect(limitField(d)).toHaveValue('7')
})

test('the calendar works from the keyboard, and Escape closes it and not the dialog', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Kian', 'Edit')
  const d = edit(page, 'Kian')
  await endsOn(d).click()
  const cal = d.getByRole('dialog', { name: 'Choose a day' })
  // it opens on today, the earliest it can pick
  await expect(cal.locator(`[data-day="${inDays(0)}"]`)).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(cal.locator(`[data-day="${inDays(1)}"]`)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(cal.locator(`[data-day="${inDays(8)}"]`)).toBeFocused()
  await page.keyboard.press('PageDown')
  const target = monthsOn(inDays(8), 1)
  await expect(cal.locator(`[data-day="${target}"]`)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(cal).toHaveCount(0)
  await expect(endsOn(d)).toHaveAttribute('data-value', target)
  await expect(endsOn(d)).toBeFocused()

  await endsOn(d).click()
  await expect(cal.locator(`[data-day="${target}"]`)).toBeFocused()
  await expect(cal.locator(`[data-day="${target}"]`).locator('xpath=..')).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Escape')
  await expect(cal).toHaveCount(0)
  await expect(d).toBeVisible()
})

test('the quick days set the end date from today, and count on from a date already set', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Kian', 'Edit')
  const d = edit(page, 'Kian')
  // with no date, the chips count from today
  const fromToday = d.getByRole('group', { name: 'Extend from today' })
  await expect(fromToday.getByRole('button', { name: '+30d' })).toHaveAttribute('title', /^30 days from today, to /)
  await fromToday.getByRole('button', { name: '+30d' }).click()
  await expect(endsOn(d)).toHaveAttribute('data-value', inDays(30))
  // and with one still to come, from that day
  const onFrom = d.getByRole('group', { name: 'Extend the end date' })
  await onFrom.getByRole('button', { name: '+30d' }).click()
  await expect(endsOn(d)).toHaveAttribute('data-value', inDays(60))
  await expect(d).toContainText('60 days left')
  // ∞ takes the date away, and pressed again brings back the one it took
  await none(d, 'No end date').click()
  await expect(endsOn(d)).toHaveAttribute('data-value', '')
  await expect(none(d, 'No end date')).toHaveAttribute('aria-pressed', 'true')
  await none(d, 'No end date').click()
  await expect(endsOn(d)).toHaveAttribute('data-value', inDays(60))
  await none(d, 'No end date').click()
  await fromToday.getByRole('button', { name: '+90d' }).click()
  await expect(endsOn(d)).toHaveAttribute('data-value', inDays(90))
  await onFrom.getByRole('button', { name: '+1y' }).click()
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/api/subscriptions/7'))
  await d.getByRole('button', { name: 'Save' }).click()
  const at = new Date(((await sent).postDataJSON() as { expiresAt: string }).expiresAt)
  const want = new Date()
  want.setDate(want.getDate() + 90)
  want.setFullYear(want.getFullYear() + 1)
  expect([at.getFullYear(), at.getMonth(), at.getDate()]).toEqual([want.getFullYear(), want.getMonth(), want.getDate()])
})

test('an expired subscription is renewed from today, and says why it stopped', async ({ page }) => {
  // the hub refuses a day that has passed, so the list is told of one that ran out two days ago, until it is renewed
  const at = (days: number) => new Date(Date.now() + days * 86400e3).toISOString()
  let renewed = false
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && r.url().endsWith('/api/subscriptions/6')) renewed = true
  })
  await page.route('**/api/subscriptions', async (route) => {
    const subs = (await (await route.fetch()).json()) as { id: number }[]
    await route.fulfill({ json: renewed ? subs : subs.map((x) => (x.id === 6 ? { ...x, expiresAt: at(-2), stopped: 'expired' } : x)) })
  })
  await openSubscriptions(page)
  await expect(row(page, 'Dana').locator('[data-status]')).toHaveText(/^Stopped · expired \d{1,2} \w{3} 20\d\d$/)
  await expect(row(page, 'Dana').getByText(/^Ended( \d{1,2} \w{3} 20\d\d)?$/)).toBeVisible()
  await pick(page, 'Dana', 'Edit')
  const d = edit(page, 'Dana')
  await expect(d).toContainText(/Stopped: it ended on \d{1,2} \w{3} 20\d\d/)
  await expect(d).toContainText('Ended 2 days ago')
  // its day has passed, so the chips count from today
  await d.getByRole('group', { name: 'Extend from today' }).getByRole('button', { name: '+30d' }).click()
  await expect(endsOn(d)).toHaveAttribute('data-value', inDays(30))
  await expect(d).toContainText('Dana works again once you save.')
  await d.getByRole('button', { name: 'Save' }).click()
  await expect(toast(page, 'Dana saved')).toBeVisible()
  await expect(row(page, 'Dana').locator('[data-status]')).not.toContainText('Stopped')
  await expect(row(page, 'Dana').getByText(/^30 days( left)?$/)).toBeVisible()
})

test('switching an expired subscription on again takes its end date away, so it works again', async ({ page, request }) => {
  expect((await request.patch('/api/subscriptions/6', { headers: PAGE, data: { expiresAt: new Date(Date.now() + 2000).toISOString() } })).ok()).toBe(true)
  await page.waitForTimeout(2500)
  await openNodeSubscriptions(page, 1)
  const status = row(page, 'Dana').locator('[data-status]')
  await expect(status).toContainText('Stopped')
  // its switch stays as it was when it stopped; off and on again is the admin saying it should work
  const on = page.getByRole('switch', { name: 'Dana on Node 1', exact: true })
  await expect(on).toHaveAttribute('aria-checked', 'true')
  await on.click()
  await expect(on).toHaveAttribute('aria-checked', 'false')
  const sent = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/api/subscriptions/6/nodes/1'))
  await on.click()
  expect((await sent).postDataJSON()).toEqual({ enabled: true })
  await expect(on).toHaveAttribute('aria-checked', 'true')
  await expect(status).not.toContainText('Stopped')
  const after = (await (await request.get('/api/subscriptions', { headers: PAGE })).json()) as { id: number; expiresAt: string | null; stopped: string }[]
  expect(after.find((x) => x.id === 6)).toMatchObject({ expiresAt: null, stopped: '' })
  if (isTable(page)) await expect(row(page, 'Dana').getByText('No end date', { exact: true })).toBeVisible()
})

test('emptying a field takes the limit or the date away', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Sara', 'Edit')
  const d = edit(page, 'Sara')
  await none(d, 'No limit').click()
  await expect(limitField(d)).toHaveValue('')
  await expect(none(d, 'No limit')).toHaveAttribute('aria-pressed', 'true')
  await expect(d).toContainText('was 100 GB')
  await none(d, 'No end date').click()
  await expect(endsOn(d)).toHaveAttribute('data-value', '')
  await expect(d).toContainText('No end date')
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/api/subscriptions/1'))
  await d.getByRole('button', { name: 'Save' }).click()
  expect((await sent).postDataJSON()).toEqual({ trafficLimit: null, expiresAt: null })
  await expectNoLimits(page, 'Sara')
})

test('saving without a change asks nothing of the hub', async ({ page }) => {
  await openSubscriptions(page)
  const seen = patches(page)
  await pick(page, 'Sara', 'Edit')
  await edit(page, 'Sara').getByRole('button', { name: 'Save' }).click()
  await expect(edit(page, 'Sara')).toHaveCount(0)
  expect(seen).toEqual([])
})

test('resetting the usage waits for Save, and starts the count again', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Reza', 'Edit')
  await limitField(edit(page, 'Reza')).fill('50')
  await edit(page, 'Reza').getByRole('button', { name: 'Save' }).click()
  await expect(row(page, 'Reza').locator('[data-status]')).toHaveText('Stopped · limit reached')

  const resets: string[] = []
  page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/reset-usage') && resets.push(r.url()))
  await pick(page, 'Reza', 'Edit')
  const d = edit(page, 'Reza')
  await d.getByRole('button', { name: 'Reset usage', exact: true }).click()
  // nothing is asked of the hub yet: the field says what it was, and the dialog what Save will do
  await expect(d).toContainText('Used 0 B from 50 GB')
  await expect(d).toContainText(/was \d+\.\d GB/)
  await expect(d).toContainText('Reza works again once you save.')
  // the same button takes it back
  await d.getByRole('button', { name: /^Undo, back to \d+\.\d GB$/ }).click()
  await expect(d).toContainText('Raise the limit or reset its usage to start it again.')
  await d.getByRole('button', { name: 'Reset usage', exact: true }).click()
  expect(resets).toEqual([])

  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/subscriptions/3/reset-usage'))
  await d.getByRole('button', { name: 'Save' }).click()
  await sent
  await expect(toast(page, 'Usage of Reza reset')).toBeVisible()
  await expect(d).toHaveCount(0)
  await expect(row(page, 'Reza').locator('[data-status]')).not.toContainText('Stopped')
  await expect(row(page, 'Reza')).toContainText('0 B of 50.0 GB')

  // the same for one that isn't stopped
  await pick(page, 'Sara', 'Reset usage')
  await expect(row(page, 'Sara')).toContainText('0 B of 100 GB')
})

test('adding a subscription can set a limit and a date at once', async ({ page }) => {
  await openSubscriptions(page)
  await page.getByRole('button', { name: 'Add subscription' }).click()
  const d = dialog(page, 'Add a subscription')
  await d.getByLabel('Name').fill('Nima')
  await d.getByLabel('Traffic limit').fill('abc')
  await addButton(d).click()
  await expect(d.getByText('Enter a number of gigabytes above zero, or leave it empty.')).toBeVisible()

  await d.getByLabel('Traffic limit').fill('5')
  await d.getByRole('group', { name: 'Set the end date' }).getByRole('button', { name: '+30 days' }).click()
  await expect(endField(d)).toHaveAttribute('data-value', inDays(30))
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/subscriptions'))
  await addButton(d).click()
  const body = (await sent).postDataJSON() as { name: string; nodeIds: number[]; trafficLimit: number; expiresAt: string }
  expect(body).toMatchObject({ name: 'Nima', trafficLimit: 5_000_000_000 })
  expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now() + 29 * 86400e3)
  await expect(toast(page, 'Nima added')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row(page, 'Nima')).toContainText('0 B of 5.0 GB')
})

test('a plain add sends no limits', async ({ page }) => {
  await openSubscriptions(page)
  await page.getByRole('button', { name: 'Add subscription' }).click()
  const d = dialog(page, 'Add a subscription')
  await d.getByLabel('Name').fill('Nima')
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/api/subscriptions'))
  await addButton(d).click()
  const body = (await sent).postDataJSON() as Record<string, unknown>
  expect(Object.keys(body).sort()).toEqual(['name', 'nodeIds'])
})

test('a node\'s own list shows the limit columns, a stopped subscription, and edits it the same way', async ({ page, request }) => {
  expect((await request.patch('/api/subscriptions/2', { headers: PAGE, data: { trafficLimit: 20_000_000_000 } })).ok()).toBe(true)
  await openNodeSubscriptions(page, 1)
  await expect(row(page, 'Ali').locator('[data-status]')).toHaveText('Stopped · limit reached')
  await expect(row(page, 'Ali')).toContainText('21.0 GB of 20.0 GB')
  await expect(page.getByRole('switch', { name: 'Ali on Node 1', exact: true })).toHaveAttribute('aria-checked', 'true')
  if (isTable(page)) await expect(page.getByRole('columnheader', { name: 'Traffic limit', exact: true })).toBeVisible()
  await row(page, 'Ali').getByRole('button', { name: 'Edit Ali', exact: true }).click()
  const d = edit(page, 'Ali')
  await expect(limitField(d)).toHaveValue('20')
  await limitField(d).fill('30')
  await d.getByRole('button', { name: 'Save' }).click()
  await expect(toast(page, 'Ali saved')).toBeVisible()
  await expect(row(page, 'Ali').locator('[data-status]')).toHaveText('Online · 2 connections')
})

test('the hub\'s own refusal shows in the dialog', async ({ page }) => {
  await openSubscriptions(page)
  // what the page lets through is checked by the page; a script (or a newer page) can send what it would not
  await page.route('**/api/subscriptions/2', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ code: 'bad_request', error: 'The traffic limit is too large.' }) })
  })
  await pick(page, 'Ali', 'Edit')
  await limitField(edit(page, 'Ali')).fill('5')
  await edit(page, 'Ali').getByRole('button', { name: 'Save' }).click()
  await expect(edit(page, 'Ali').getByRole('alert')).toContainText('The traffic limit is too large.')
})

test('the edit dialog in Persian: right to left, its words, and the quick days', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('remote-nodes.language', 'fa'))
  await openSubscriptions(page)
  await row(page, 'Sara').getByRole('button', { name: 'ویرایش Sara', exact: true }).click()
  const d = dialog(page, 'ویرایش Sara')
  expect(await d.evaluate((el) => getComputedStyle(el).direction)).toBe('rtl')
  await expect(limitField(d, 'سقف')).toHaveValue('100')
  await expect(endsOn(d, 'پایان در')).toHaveAttribute('data-value', inDays(41))
  // the calendar is the Persian one: Saturday first, Persian names and digits, and right to left on the keys
  await endsOn(d, 'پایان در').click()
  const cal = d.getByRole('dialog', { name: 'انتخاب روز' })
  await expect(cal.getByRole('columnheader').first()).toHaveText('ش')
  await expect(cal.getByRole('grid')).toHaveAttribute('aria-label', /آذر|دی|بهمن|اسفند|فروردین|اردیبهشت|خرداد|تیر|مرداد|شهریور|مهر|آبان/)
  const chosen = cal.locator(`[data-day="${inDays(41)}"]`)
  await expect(chosen).toHaveText(/^[۰-۹]+$/)
  await expect(chosen).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(cal.locator(`[data-day="${inDays(42)}"]`)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(cal).toHaveCount(0)
  await expect(d.getByRole('group', { name: 'تمدید تاریخ پایان' }).getByRole('button')).toHaveText(['+۷ روز', '+۳۰ روز', '+۹۰ روز', '+۱ سال'])
  await expect(d.getByRole('group', { name: 'افزودن به سقف' }).getByRole('button')).toHaveText(['+۱۰ گیگ', '+۲۰ گیگ', '+۵۰ گیگ', '+۱۰۰ گیگ'])
  await expect(d).toContainText('مصرف ۶۲٫۰ گیگابایت از ۱۰۰ گیگابایت')
  await expect(d).toContainText('۴۱ روز مانده')
  await expect(d.getByRole('button', { name: 'صفر کردن مصرف', exact: true })).toBeVisible()
})
