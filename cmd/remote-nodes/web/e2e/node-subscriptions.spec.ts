import type { Page } from '@playwright/test'
import { PAGE, dialog, expect, popover, test, toast } from './fixtures'
import { addButton, addViaApi, fillToLimit, flip, flipper, isTable, listed, openEditWith, openNodeSubscriptions, openSubscriptions, pick, row, statusDot } from './subs'

const tile = (page: Page, label: string) => page.locator('main .grid > div').filter({ hasText: label })
const add = (page: Page) => page.getByRole('button', { name: 'Add subscription' })
/** The name in a row, dimmed while it is off here. */
const nameOf = (page: Page, name: string) => row(page, name).locator('[data-status] > span').filter({ hasText: name })

test("a working node's tab shows how many subscriptions are on it, who is online, its traffic, and every subscription", async ({ page }) => {
  await openNodeSubscriptions(page, 1)
  await expect(page.getByRole('tab', { name: 'Subscriptions' })).toHaveAttribute('aria-selected', 'true')

  await expect(tile(page, 'On this node')).toHaveText('On this node 6 of 7 Kian is off', { useInnerText: true })
  await expect(tile(page, 'Online now')).toHaveText('Online now 3 on 9 connections', { useInnerText: true })
  await expect(tile(page, 'Today')).toHaveText('Today 4.1 GB ↑ 1.0 GB · ↓ 3.1 GB', { useInnerText: true })
  await expect(tile(page, 'Last 30 days')).toHaveText('Last 30 days 122 GB ↑ 28.0 GB · ↓ 94.0 GB', { useInnerText: true })

  await expect(add(page)).toBeVisible()
  await expect(add(page)).not.toHaveAttribute('aria-disabled', 'true')

  // the dot before each name says how it is doing on this node
  const rows: [name: string, status: string, today: string, month: string][] = [
    ['Ali', 'Online. 2 connections', '640 MB', '21.0 GB in 30 days'],
    ['Dana', 'Offline. last seen 2 days ago', '0 B', '600 MB in 30 days'],
    ['Kian', 'Off', '0 B', '5.2 GB in 30 days'],
    ['Mina', 'Offline. last seen 3 hours ago', '310 MB', '9.4 GB in 30 days'],
    ['Parsa', 'Offline. last seen yesterday', '0 B', '1.1 GB in 30 days'],
    ['Reza', 'Online. 4 connections', '1.9 GB', '52.0 GB in 30 days'],
    ['Sara', 'Online. 3 connections', '1.2 GB', '38.0 GB in 30 days'],
  ]
  for (const [name, status, today, month] of rows) {
    const r = row(page, name)
    await expect(r, name).toBeVisible()
    await expect(statusDot(page, name)).toHaveAccessibleName(status)
    await expect(r).toContainText(`${today} today`)
    await expect(r).toContainText(month)
    await expect(r.getByRole('button', { name: `Edit ${name}`, exact: true })).toBeVisible()
  }
  expect(await listed(page)).toEqual(rows.map(([name]) => name))
  if (isTable(page)) await expect(page.getByRole('columnheader')).toHaveText(['Subscription', 'Traffic', 'Traffic limit', 'Days left', 'Actions'])

  // one that is off here is muted, and has no link to share: Edit is its only button beside the dot
  await expect(nameOf(page, 'Kian')).toHaveClass(/text-muted-foreground/)
  await expect(row(page, 'Kian').getByRole('button')).toHaveCount(2)
  await expect(row(page, 'Kian').getByRole('button', { name: 'Share', exact: true })).toHaveCount(0)
  await expect(nameOf(page, 'Sara')).not.toHaveClass(/text-muted-foreground/)
  await expect(row(page, 'Sara').getByRole('button', { name: 'Share', exact: true })).toBeVisible()
})

test("the unreachable node's tab says what it can't know", async ({ page }) => {
  await openNodeSubscriptions(page, 2)
  await expect(tile(page, 'On this node')).toHaveText('On this node 4 of 7 3 are off', { useInnerText: true })
  await expect(tile(page, 'Online now')).toHaveText('Online now – unknown while unreachable', { useInnerText: true })
  for (const name of ['Sara', 'Reza', 'Dana', 'Kian']) await expect(statusDot(page, name)).toHaveAccessibleName('Unknown. node unreachable')
  for (const name of ['Ali', 'Mina', 'Parsa']) await expect(statusDot(page, name)).toHaveAccessibleName('Off')
  // the switch is for this node alone, and says when it counts once it is on
  await pick(page, 'Ali', 'Edit')
  const d = dialog(page, 'Edit Ali')
  await expect(d.getByRole('switch')).toHaveCount(1)
  await expect(d).not.toContainText('when it is back')
  await flipper(page, 'Ali', 'Node 2').click()
  await expect(d).toContainText('when it is back')
  await d.getByRole('button', { name: 'Save' }).click()
  await expect(toast(page, 'Ali saved')).toBeVisible()
  await expect(tile(page, 'On this node')).toContainText('5 of 7', { useInnerText: true })
})

test('the switch in Edit turns a subscription off for this node only; the tile follows', async ({ page }) => {
  await openNodeSubscriptions(page, 1)
  const sent = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/api/subscriptions/1/nodes/1'))
  await flip(page, 'Sara', 'Node 1', false)
  expect((await sent).postDataJSON()).toEqual({ enabled: false })
  await expect(toast(page, 'Sara saved')).toBeVisible()
  await expect(tile(page, 'On this node')).toContainText('5 of 7', { useInnerText: true })
  await expect(tile(page, 'On this node')).toContainText('2 are off')
  await expect(statusDot(page, 'Sara')).toHaveAccessibleName('Off')
  await expect(nameOf(page, 'Sara')).toHaveClass(/text-muted-foreground/)
  await expect(row(page, 'Sara').getByRole('button', { name: 'Share', exact: true })).toHaveCount(0)
  await expect(tile(page, 'Online now')).toContainText('2')

  await flip(page, 'Sara', 'Node 1', true)
  await expect(tile(page, 'On this node')).toContainText('6 of 7', { useInnerText: true })
  await expect(tile(page, 'On this node')).toContainText('Kian is off')
  await expect(row(page, 'Sara').getByRole('button', { name: 'Share', exact: true })).toBeVisible()

  // everybody on: the tile says so
  await flip(page, 'Kian', 'Node 1', true)
  await expect(tile(page, 'On this node')).toContainText('7 of 7', { useInnerText: true })
  await expect(tile(page, 'On this node')).toContainText('all on')
  // the root tab sees the same switch, and Node 2's as it was
  await openSubscriptions(page)
  await openEditWith(page, 'Kian', 'Node 1', true)
  await expect(flipper(page, 'Kian', 'Node 2')).toHaveAttribute('aria-checked', 'true')
})

test('adds a subscription from the node, which then shows in the list and the count', async ({ page }) => {
  await openNodeSubscriptions(page, 1)
  await add(page).click()
  const d = dialog(page, 'Add a subscription')
  await expect(d).toContainText("3 places left. Its link is ready as soon as it's added.")
  await expect(d.getByRole('checkbox', { name: 'Node 1', exact: true })).toBeChecked()
  await expect(d.getByRole('checkbox', { name: 'Node 2 unreachable' })).not.toBeChecked()
  await expect(d.getByRole('checkbox', { name: 'Node 3 installing' })).toBeDisabled()
  await d.getByLabel('Name').fill('Nika')
  await addButton(d).click()
  await expect(toast(page, 'Nika added')).toBeVisible()
  const share = dialog(page, "Share Nika's link")
  await expect(share.locator('[data-link]')).toHaveText(/@203\.0\.113\.24:443\?.*#Nika$/)
  await share.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(tile(page, 'On this node')).toContainText('7 of 8', { useInnerText: true })
  await expect(row(page, 'Nika').getByRole('button', { name: 'Share', exact: true })).toBeVisible()
  expect(await listed(page)).toHaveLength(8)
  // a name already used is refused here too
  await add(page).click()
  await dialog(page, 'Add a subscription').getByLabel('Name').fill('Nika')
  await page.keyboard.press('Enter')
  await expect(dialog(page, 'Add a subscription')).toContainText('That name is already used.')
})

test('edits and deletes from the node, and the tiles follow', async ({ page }) => {
  await openNodeSubscriptions(page, 1)
  await pick(page, 'Reza', 'Edit')
  await dialog(page, 'Edit Reza').getByLabel('Name').fill('Rezvan')
  await page.keyboard.press('Enter')
  await expect(toast(page, 'Renamed to Rezvan')).toBeVisible()
  await expect(statusDot(page, 'Rezvan')).toHaveAccessibleName('Online. 4 connections')
  await expect(row(page, 'Reza')).toHaveCount(0)

  await pick(page, 'Rezvan', 'Delete subscription')
  await page.getByRole('alertdialog', { name: 'Delete Rezvan?' }).getByRole('button', { name: 'Delete subscription' }).click()
  await expect(toast(page, 'Rezvan deleted')).toBeVisible()
  await expect(row(page, 'Rezvan')).toHaveCount(0)
  await expect(tile(page, 'On this node')).toContainText('5 of 6', { useInnerText: true })
  await expect(tile(page, 'Online now')).toContainText('2')
  await expect(tile(page, 'Online now')).toContainText('on 5 connections')
  expect(await listed(page)).toEqual(['Ali', 'Dana', 'Kian', 'Mina', 'Parsa', 'Sara'])
})

test('at the limit the button is dimmed, with the same popover that says why', async ({ page, request }) => {
  await fillToLimit(request)
  await openNodeSubscriptions(page, 1)
  await expect(add(page)).toHaveAttribute('aria-disabled', 'true')
  await expect(popover(page)).toHaveCount(0)
  await page.getByRole('searchbox').focus()
  await page.keyboard.press('Tab')
  await expect(add(page)).toBeFocused()
  await expect(popover(page)).toContainText('This router holds at most 10 subscriptions.')
  await add(page).click({ force: true })
  await expect(dialog(page, 'Add a subscription')).toHaveCount(0)
  await expect(popover(page)).toBeVisible()
  const box = (await popover(page).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
})

test('with no subscriptions at all, the tab offers the first one', async ({ page, request }) => {
  for (let id = 1; id <= 7; id += 1) expect((await request.delete(`/api/subscriptions/${id}`, { headers: PAGE })).ok()).toBe(true)
  await page.goto('/#/nodes/1/subscriptions')
  await expect(page.getByRole('heading', { name: 'No subscriptions yet' })).toBeVisible()
  await expect(page.getByText('add a node first')).toHaveCount(0)
  await expect(tile(page, 'On this node')).toContainText('0 of 0', { useInnerText: true })
  await expect(page.getByRole('searchbox')).toHaveCount(0)
  await page.getByRole('button', { name: 'Add your first subscription' }).click()
  const d = dialog(page, 'Add a subscription')
  await expect(d.getByRole('checkbox', { name: /^Node 1/ })).toBeChecked()
  await d.getByLabel('Name').fill('Nika')
  await page.keyboard.press('Enter')
  await expect(toast(page, 'Nika added')).toBeVisible()
  await expect(dialog(page, "Share Nika's link")).toBeVisible()
})

test('a subscription added elsewhere turns up at the next load, in its place by name', async ({ page, request }) => {
  await openNodeSubscriptions(page, 1)
  await addViaApi(request, 'Bahar')
  await page.reload()
  await expect(row(page, 'Bahar')).toBeVisible()
  expect(await listed(page)).toEqual(['Ali', 'Bahar', 'Dana', 'Kian', 'Mina', 'Parsa', 'Reza', 'Sara'])
})
