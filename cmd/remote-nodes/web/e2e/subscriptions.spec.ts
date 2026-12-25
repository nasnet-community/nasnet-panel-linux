import type { Page } from '@playwright/test'
import { PAGE, dialog, expect, liftLimit, popover, reset, test, toast } from './fixtures'
import { addButton, addViaApi, fillToLimit, flip, flipper, listed, openEditWith, openNodeSubscriptions, openSubscriptions, pick, placeTabs, row, statusDot } from './subs'

const tile = (page: Page, label: string) => page.locator('main .grid > div').filter({ hasText: label })
const add = (page: Page) => page.getByRole('button', { name: 'Add subscription' })

// what the design board shows: who is on which node (Node 1, Node 2), how each is doing (the words behind its dot), what it moved
const SAMPLE: [name: string, on: [boolean, boolean], status: string, today: string, month: string][] = [
  ['Sara', [true, true], 'Online. on Node 1 · 3 connections', '1.2 GB', '38.0 GB in 30 days'],
  ['Ali', [true, false], 'Online. on Node 1 · 2 connections', '640 MB', '21.0 GB in 30 days'],
  ['Reza', [true, true], 'Online. on Node 1 · 4 connections', '1.9 GB', '52.0 GB in 30 days'],
  ['Mina', [true, false], 'Offline. last seen 3 hours ago', '310 MB', '9.4 GB in 30 days'],
  ['Parsa', [true, false], 'Offline. last seen yesterday', '0 B', '1.1 GB in 30 days'],
  ['Dana', [true, true], 'Offline. last seen 2 days ago', '0 B', '600 MB in 30 days'],
  ['Kian', [false, true], 'Offline. last seen 25 minutes ago', '210 MB', '5.2 GB in 30 days'],
]

test('the tab shows the sample data: the tiles, the toolbar, and every subscription with its status and traffic', async ({ page, isMobile }) => {
  await openSubscriptions(page)

  await expect(tile(page, 'Subscriptions')).toHaveText('Subscriptions 7 of 10 3 places left', { useInnerText: true })
  await expect(tile(page, 'Online now')).toHaveText('Online now 3 on Node 1', { useInnerText: true })
  await expect(tile(page, 'Today')).toHaveText('Today 4.3 GB ↑ 1.1 GB · ↓ 3.2 GB', { useInnerText: true })
  await expect(tile(page, 'Last 30 days')).toHaveText('Last 30 days 127 GB ↑ 31.8 GB · ↓ 95.5 GB', { useInnerText: true })

  await expect(page.getByRole('searchbox', { name: 'Search subscriptions' })).toBeVisible()
  await expect(add(page)).toBeVisible()
  await expect(add(page)).not.toHaveAttribute('aria-disabled', 'true')

  for (const [name, , status, today, month] of SAMPLE) {
    const r = row(page, name)
    await expect(r, name).toBeVisible()
    await expect(statusDot(page, name)).toHaveAccessibleName(status)
    await expect(r).toContainText(`${today} today`)
    await expect(r).toContainText(month)
    // a row has two actions beside its dot and no menu: the rest is in the Edit dialog
    await expect(r.getByRole('button', { name: 'Share', exact: true })).toBeVisible()
    await expect(r.getByRole('button', { name: `Edit ${name}`, exact: true })).toBeVisible()
    await expect(r.getByRole('button')).toHaveCount(3)
  }

  if (!isMobile) await expect(page.getByRole('columnheader')).toHaveText(['Subscription', 'Traffic', 'Traffic limit', 'Days left', 'Actions'])
  // green while connected, and only then
  await expect(statusDot(page, 'Sara').locator('[data-status]')).toHaveAttribute('data-status', 'online')
  await expect(statusDot(page, 'Mina').locator('[data-status]')).toHaveAttribute('data-status', 'unknown')
})

test('the dot before a name says in words how the subscription is doing', async ({ page, isMobile }) => {
  await openSubscriptions(page)
  await expect(popover(page)).toHaveCount(0)
  if (isMobile) await statusDot(page, 'Sara').tap()
  else await statusDot(page, 'Sara').hover()
  await expect(popover(page)).toContainText('Online')
  await expect(popover(page)).toContainText('on Node 1 · 3 connections')
})

test('the Edit dialog has a switch for every place, and says which can\'t be reached', async ({ page }) => {
  await openSubscriptions(page)
  for (const [name, on] of SAMPLE) {
    await pick(page, name, 'Edit')
    const d = dialog(page, `Edit ${name}`)
    await expect(flipper(page, name, 'Node 1'), `${name} on Node 1`).toHaveAttribute('aria-checked', String(on[0]))
    await expect(flipper(page, name, 'Node 2'), `${name} on Node 2`).toHaveAttribute('aria-checked', String(on[1]))
    const places = d.getByRole('group', { name: 'Switched on for' })
    await expect(places).toContainText(/Node 2\s*unreachable/)
    // where a switch is on for the node that is down, it says when it takes effect
    if (on[1]) await expect(places).toContainText('when it is back')
    else await expect(places).not.toContainText('when it is back')
    // a node still installing has no switch yet
    await expect(d.getByRole('switch')).toHaveCount(2)
    await d.getByRole('button', { name: 'Cancel' }).click()
    await expect(d).toHaveCount(0)
  }
})

test('the search keeps the names that hold it, and says so when none does', async ({ page }) => {
  await openSubscriptions(page)
  const search = page.getByRole('searchbox', { name: 'Search subscriptions' })
  await search.fill('AR')
  await expect.poll(() => listed(page)).toEqual(['Parsa', 'Sara'])
  await search.fill('zz')
  await expect(page.getByText('zz')).toBeVisible()
  expect(await listed(page)).toEqual([])
  await search.fill('')
  await expect.poll(() => listed(page)).toHaveLength(7)
})

test('a table on wide screens, cards on phones', async ({ page, isMobile }) => {
  await openSubscriptions(page)
  if (isMobile) {
    await expect(page.getByRole('table')).toHaveCount(0)
    // one card each
    const card = row(page, 'Sara')
    await expect(card).toContainText('1.2 GB today · 38.0 GB in 30 days')
  } else {
    await expect(page.getByRole('table')).toHaveCount(1)
    // the headings, then one row per subscription
    await expect(page.getByRole('row')).toHaveCount(8)
  }
})

test('the table gives way to cards below 1024 px, and neither scrolls sideways or hides its buttons', async ({ page, isMobile }) => {
  test.skip(isMobile, 'sets its own widths')
  for (const open of [() => openSubscriptions(page), () => openNodeSubscriptions(page, 1)]) {
    for (const [width, table] of [[1280, true], [1024, true], [1023, false], [768, false], [360, false]] as const) {
      await page.setViewportSize({ width, height: 900 })
      await open()
      await expect(page.getByRole('table'), `${width} px`).toHaveCount(table ? 1 : 0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width} px`).toBeLessThanOrEqual(0)
      // the last button of a row is in sight without scrolling the table sideways
      await page.getByRole('button', { name: 'Edit Ali' }).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 400))
      await expect(page.getByRole('button', { name: 'Edit Ali' }), `${width} px`).toBeInViewport({ ratio: 1 })
    }
  }
})

test('the subscriptions are in order of name, whatever the order they were added in', async ({ page }) => {
  await openSubscriptions(page)
  expect(await listed(page)).toEqual(['Ali', 'Dana', 'Kian', 'Mina', 'Parsa', 'Reza', 'Sara'])
  // a new one finds its place, and "Extra 2" comes before "Extra 10"
  await addViaApi(page.request, 'extra 10')
  await addViaApi(page.request, 'Extra 2')
  await page.reload()
  await expect(row(page, 'Extra 2')).toBeVisible()
  expect(await listed(page)).toEqual(['Ali', 'Dana', 'Extra 2', 'extra 10', 'Kian', 'Mina', 'Parsa', 'Reza', 'Sara'])
})

test('adds a subscription on the nodes ticked, then offers its link', async ({ page }) => {
  await openSubscriptions(page)
  await add(page).click()
  const d = dialog(page, 'Add a subscription')
  await expect(d).toContainText("3 places left. Its link is ready as soon as it's added.")
  await expect(d.getByLabel('Name')).toBeFocused()
  await expect(d).toContainText('The app shows this name too.')
  // the node that works is ticked; the one that can't be reached can be, but isn't; an installing one can't
  await expect(d.getByRole('checkbox', { name: 'Node 1', exact: true })).toBeChecked()
  await expect(d.getByRole('checkbox', { name: 'Node 2 unreachable' })).not.toBeChecked()
  await expect(d.getByRole('checkbox', { name: 'Node 2 unreachable' })).toBeEnabled()
  await expect(d.getByRole('checkbox', { name: 'Node 3 installing' })).toBeDisabled()
  await expect(d).toContainText('Each node gives it its own link.')

  await d.getByLabel('Name').fill('  Nika ')
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/subscriptions') && r.method() === 'POST')
  // with a node ticked its link is ready at once, and the button says what comes next
  await expect(addButton(d)).toHaveText('Add and share')
  await addButton(d).click()
  expect((await sent).postDataJSON()).toEqual({ name: 'Nika', nodeIds: [1] })
  await expect(toast(page, 'Nika added')).toBeVisible()

  // its link is ready: the share dialog opens on it
  const share = dialog(page, "Share Nika's link")
  await expect(share).toBeVisible()
  await expect(share.locator('[data-link]')).toHaveText(/^vless:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@203\.0\.113\.24:443\?.*#Nika$/)
  await share.getByRole('button', { name: 'Close', exact: true }).click()

  // the list and the count follow, with Nika on Node 1 only
  await expect(tile(page, 'Subscriptions')).toContainText('8 of 10', { useInnerText: true })
  await expect(tile(page, 'Subscriptions')).toContainText('2 places left')
  await expect(statusDot(page, 'Nika')).toHaveAccessibleName(/never connected/)
  await expect(row(page, 'Nika')).toContainText('0 B today')
  await openEditWith(page, 'Nika', 'Node 1', true)
  await expect(flipper(page, 'Nika', 'Node 2')).toHaveAttribute('aria-checked', 'false')
})

test('ticking the unreachable node too gives one link for each, and the picker says which node is down', async ({ page }) => {
  await openSubscriptions(page)
  await add(page).click()
  const d = dialog(page, 'Add a subscription')
  await d.getByLabel('Name').fill('Nika')
  await d.getByRole('checkbox', { name: 'Node 2 unreachable' }).check()
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/subscriptions') && r.method() === 'POST')
  await addButton(d).click()
  expect((await sent).postDataJSON()).toEqual({ name: 'Nika', nodeIds: [1, 2] })
  // two links, so the dialog says links, and has a tab for each
  const share = dialog(page, "Share Nika's links")
  await expect(share).toContainText('One link per place.')
  await expect(placeTabs(share)).toHaveText(['Node 1', 'Node 2 unreachable'])
  await expect(share.getByRole('tab', { name: 'Node 2 unreachable' })).toBeVisible()
  await expect(share.getByRole('tab', { name: 'Node 1' })).toHaveAttribute('aria-selected', 'true')
})

test('a subscription on no node is allowed: it has no link to share yet', async ({ page }) => {
  await openSubscriptions(page)
  await add(page).click()
  const d = dialog(page, 'Add a subscription')
  await d.getByLabel('Name').fill('Nika')
  await d.getByRole('checkbox', { name: 'Node 1', exact: true }).uncheck()
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/subscriptions') && r.method() === 'POST')
  // with nothing ticked there is no link to share, and the button doesn't promise one
  await expect(addButton(d)).toHaveText('Add subscription')
  await addButton(d).click()
  expect((await sent).postDataJSON()).toEqual({ name: 'Nika', nodeIds: [] })
  await expect(toast(page, 'Nika added')).toBeVisible()
  // nothing to share, so no dialog and no Share button, and its dot says why
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const r = row(page, 'Nika')
  await expect(statusDot(page, 'Nika')).toHaveAccessibleName('Off. on every node')
  await expect(r.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0)
  await expect(r.getByRole('button', { name: 'Edit Nika', exact: true })).toBeVisible()
})

test('a name is needed, and one already used is refused under the field, keeping what was typed', async ({ page }) => {
  await openSubscriptions(page)
  await add(page).click()
  const d = dialog(page, 'Add a subscription')
  let posts = 0
  page.on('request', (r) => r.method() === 'POST' && r.url().endsWith('/api/subscriptions') && (posts += 1))
  await addButton(d).click()
  await expect(d).toContainText('Give the subscription a name.')
  await expect(d.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true')
  expect(posts).toBe(0)

  // case doesn't make a name new
  await d.getByLabel('Name').fill('sara')
  await addButton(d).click()
  await expect(d).toContainText('That name is already used.')
  await expect(d.getByLabel('Name')).toHaveValue('sara')
  await expect(d.getByLabel('Name')).toHaveAttribute('aria-invalid', 'true')
  expect(posts).toBe(1)
  await expect(dialog(page, "Share sara's link")).toHaveCount(0)

  // another name goes through, and the message is gone with the dialog
  await d.getByLabel('Name').fill('Sam')
  await addButton(d).click()
  await expect(toast(page, 'Sam added')).toBeVisible()
  await expect(dialog(page, 'Add a subscription')).toHaveCount(0)
})

test('Enter in the name field adds it', async ({ page }) => {
  await openSubscriptions(page)
  await add(page).click()
  await dialog(page, 'Add a subscription').getByLabel('Name').fill('Nika')
  await page.keyboard.press('Enter')
  await expect(toast(page, 'Nika added')).toBeVisible()
})

test.describe('at the limit', () => {
  test('the count and a popover on the dimmed button say why', async ({ page, request, isMobile }) => {
    await fillToLimit(request)
    await openSubscriptions(page)
    await expect(tile(page, 'Subscriptions')).toContainText('10 of 10', { useInnerText: true })
    await expect(tile(page, 'Subscriptions')).toContainText('0 places left')
    // aria-disabled, not disabled: it can take focus, so keyboards and touch can reach the reason
    await expect(add(page)).toHaveAttribute('aria-disabled', 'true')
    await expect(add(page)).toHaveAccessibleDescription(/This router holds at most 10 subscriptions/)
    await expect(popover(page)).toHaveCount(0)

    if (!isMobile) {
      await add(page).hover()
      await expect(popover(page)).toHaveText('This router holds at most 10 subscriptions. Each subscription is a client on every node it is on. Remove one to add another.')
      await page.mouse.move(2, 2)
      await expect(popover(page)).toHaveCount(0)
    }

    // by keyboard: Tab from the search lands on the button
    await page.getByRole('searchbox', { name: 'Search subscriptions' }).focus()
    await page.keyboard.press('Tab')
    await expect(add(page)).toBeFocused()
    await expect(popover(page)).toBeVisible()

    // pressing it opens no form, and keeps the reason in view
    if (isMobile) await add(page).tap({ force: true })
    else await add(page).click({ force: true })
    await expect(dialog(page, 'Add a subscription')).toHaveCount(0)
    await expect(popover(page)).toBeVisible()
    // the popover stays on the screen, whatever the width
    const box = (await popover(page).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  })

  test('with room left the button is live again', async ({ page, request }) => {
    await fillToLimit(request, 9)
    await openSubscriptions(page)
    await expect(tile(page, 'Subscriptions')).toContainText('9 of 10', { useInnerText: true })
    await expect(add(page)).not.toHaveAttribute('aria-disabled', 'true')
    await add(page).click()
    // one place left, in the singular
    await expect(dialog(page, 'Add a subscription')).toContainText("1 place left. Its link is ready as soon as it's added.")
  })

  test('a subscription added elsewhere while the dialog is open meets the limit, and the dialog says so', async ({ page, request }) => {
    await fillToLimit(request, 9)
    await openSubscriptions(page)
    await add(page).click()
    const d = dialog(page, 'Add a subscription')
    await d.getByLabel('Name').fill('Nika')
    // somebody else takes the last place
    expect((await addViaApi(request, 'Taken')).ok()).toBe(true)
    await addButton(d).click()
    await expect(d.getByRole('alert')).toHaveText('This router has reached its limit of subscriptions. Remove one to add another.')
    // the name is kept, and nothing was added
    await expect(d.getByLabel('Name')).toHaveValue('Nika')
    await expect(toast(page, 'Nika added')).toHaveCount(0)
  })

  test('the hub refuses the 11th with its own code', async ({ request }) => {
    await fillToLimit(request)
    const res = await addViaApi(request, 'Eleven')
    expect(res.status()).toBe(409)
    expect((await res.json()).code).toBe('subscription_limit')
    const again = await request.post('/api/subscriptions', { headers: PAGE, data: { name: 'Sara', nodeIds: [] } })
    // at the limit the limit is what is reported, not the name
    expect((await again.json()).code).toBe('subscription_limit')
  })
})

test('edits the name of a subscription: the list and the link carry the new name', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Sara', 'Edit')
  const d = dialog(page, 'Edit Sara')
  await expect(d.getByLabel('Name')).toHaveValue('Sara')
  await d.getByLabel('Name').fill('Sarah')
  const sent = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/api/subscriptions/1'))
  await d.getByRole('button', { name: 'Save' }).click()
  expect((await sent).postDataJSON()).toEqual({ name: 'Sarah' })
  await expect(toast(page, 'Renamed to Sarah')).toBeVisible()
  await expect(row(page, 'Sarah')).toBeVisible()
  await expect(row(page, 'Sara')).toHaveCount(0)
  // still on the node it was on
  await pick(page, 'Sarah', 'Edit')
  await expect(flipper(page, 'Sarah', 'Node 1')).toHaveAttribute('aria-checked', 'true')
  await dialog(page, 'Edit Sarah').getByRole('button', { name: 'Cancel' }).click()

  await row(page, 'Sarah').getByRole('button', { name: 'Share', exact: true }).click()
  await expect(page.locator('[data-link]')).toHaveText(/^vless:\/\/3f0c9a52-7d1e-4b8a-9c44-0e5b2a1d6f73@.*#Sarah$/)
})

test('a new name keeps to the rules: a name is needed, one in use is refused, an unchanged one asks nothing, Enter saves', async ({ page }) => {
  await openSubscriptions(page)
  let patches = 0
  page.on('request', (r) => r.method() === 'PATCH' && (patches += 1))

  await pick(page, 'Sara', 'Edit')
  const d = dialog(page, 'Edit Sara')
  await d.getByLabel('Name').fill('  ')
  await d.getByRole('button', { name: 'Save' }).click()
  await expect(d).toContainText('Give the subscription a name.')
  await d.getByLabel('Name').fill('dana')
  await d.getByRole('button', { name: 'Save' }).click()
  await expect(d).toContainText('That name is already used.')
  expect(patches).toBe(1)

  // back to what it was: nothing to send
  await d.getByLabel('Name').fill('Sara')
  await d.getByRole('button', { name: 'Save' }).click()
  await expect(d).toHaveCount(0)
  expect(patches).toBe(1)

  // a change of case alone is a rename, and Enter saves it
  await pick(page, 'Sara', 'Edit')
  await dialog(page, 'Edit Sara').getByLabel('Name').fill('SARA')
  await page.keyboard.press('Enter')
  await expect(toast(page, 'Renamed to SARA')).toBeVisible()
  expect(patches).toBe(2)
})

test('holds a name to 64 characters, in the add dialog and in an edit, and shows the hub\'s sentence for a longer one', async ({ page }) => {
  await openSubscriptions(page)
  // adding
  await page.getByRole('button', { name: 'Add subscription' }).first().click()
  const add = dialog(page, 'Add a subscription')
  await expect(add.getByLabel('Name')).toHaveAttribute('maxlength', '64')
  await add.getByLabel('Name').pressSequentially('x'.repeat(70))
  expect(await add.getByLabel('Name').inputValue()).toHaveLength(64)
  // one that got past the field is refused by the hub in its own words
  await liftLimit(add.getByLabel('Name'))
  await add.getByLabel('Name').fill('y'.repeat(65))
  await addButton(add).click()
  await expect(add.getByRole('alert')).toContainText('The name can have at most 64 characters.')
  await add.getByRole('button', { name: 'Cancel' }).click()

  // editing
  await pick(page, 'Sara', 'Edit')
  const rename = dialog(page, 'Edit Sara')
  await expect(rename.getByLabel('Name')).toHaveAttribute('maxlength', '64')
  await liftLimit(rename.getByLabel('Name'))
  await rename.getByLabel('Name').fill('y'.repeat(65))
  await rename.getByRole('button', { name: 'Save' }).click()
  await expect(rename.getByRole('alert')).toContainText('The name can have at most 64 characters.')
})

test('deletes a subscription after asking, and the count drops', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Sara', 'Delete subscription')
  const d = page.getByRole('alertdialog', { name: 'Delete Sara?' })
  await expect(d).toContainText('The subscription is removed everywhere, and its links stop working.')
  // the button that does it is the danger one
  await expect(d.getByRole('button', { name: 'Delete subscription' })).toHaveClass(/bg-destructive/)

  // Cancel keeps it, and goes back to the Edit dialog the question came from
  await d.getByRole('button', { name: 'Cancel' }).click()
  await expect(d).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Edit Sara' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(row(page, 'Sara')).toBeVisible()

  await pick(page, 'Sara', 'Delete subscription')
  const sent = page.waitForRequest((r) => r.method() === 'DELETE' && r.url().endsWith('/api/subscriptions/1'))
  await page.getByRole('alertdialog', { name: 'Delete Sara?' }).getByRole('button', { name: 'Delete subscription' }).click()
  await sent
  await expect(toast(page, 'Sara deleted')).toBeVisible()
  await expect(row(page, 'Sara')).toHaveCount(0)
  await expect(tile(page, 'Subscriptions')).toContainText('6 of 10', { useInnerText: true })
  await expect(tile(page, 'Subscriptions')).toContainText('4 places left')
  await expect(add(page)).not.toHaveAttribute('aria-disabled', 'true')
})

test('deleting what is already gone says so inside the dialog', async ({ page, request }) => {
  await openSubscriptions(page)
  await pick(page, 'Sara', 'Delete subscription')
  expect((await request.delete('/api/subscriptions/1', { headers: PAGE })).ok()).toBe(true)
  const d = page.getByRole('alertdialog', { name: 'Delete Sara?' })
  await d.getByRole('button', { name: 'Delete subscription' }).click()
  await expect(d.getByRole('alert')).toHaveText('It no longer exists. Reload the page.')
  await d.getByRole('button', { name: 'Cancel' }).click()
  await expect(d).toHaveCount(0)
})

test('Edit opened before the list of nodes has come still knows where the subscription is on', async ({ page }) => {
  let come = () => {}
  const held = new Promise<void>((done) => (come = done))
  await page.route('**/api/nodes', async (route) => {
    await held
    await route.continue()
  })
  await openSubscriptions(page)
  await pick(page, 'Sara', 'Edit')
  const d = dialog(page, 'Edit Sara')
  await expect(d).toBeVisible()
  await expect(d.getByRole('switch')).toHaveCount(0)
  come()
  await expect(flipper(page, 'Sara', 'Node 1')).toHaveAttribute('aria-checked', 'true')
  await expect(flipper(page, 'Sara', 'Node 2')).toHaveAttribute('aria-checked', 'true')
})

test('a switch in Edit turns a subscription off for a node on Save, and on again with the same link', async ({ page }) => {
  await openSubscriptions(page)
  let puts = 0
  page.on('request', (r) => r.method() === 'PUT' && (puts += 1))
  await pick(page, 'Sara', 'Edit')
  const d = dialog(page, 'Edit Sara')
  await expect(flipper(page, 'Sara', 'Node 1')).toHaveAttribute('aria-checked', 'true')
  await flipper(page, 'Sara', 'Node 1').click()
  await expect(flipper(page, 'Sara', 'Node 1')).toHaveAttribute('aria-checked', 'false')
  // like the other fields it is marked as changed, and waits for Save
  await expect(d.getByRole('group', { name: 'Switched on for' }).locator('.bg-info')).toHaveCount(1)
  await page.waitForTimeout(300)
  expect(puts).toBe(0)
  const sent = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/api/subscriptions/1/nodes/1'))
  await d.getByRole('button', { name: 'Save' }).click()
  expect((await sent).postDataJSON()).toEqual({ enabled: false })
  await expect(toast(page, 'Sara saved')).toBeVisible()
  await expect(d).toHaveCount(0)
  // only what changed was sent
  expect(puts).toBe(1)

  // Sara is still on Node 2, and off on Node 1
  await openEditWith(page, 'Sara', 'Node 1', false)
  await expect(flipper(page, 'Sara', 'Node 2')).toHaveAttribute('aria-checked', 'true')
  await d.getByRole('button', { name: 'Cancel' }).click()

  await flip(page, 'Sara', 'Node 1', true)
  await expect(d).toHaveCount(0)
  await openEditWith(page, 'Sara', 'Node 1', true)
  await d.getByRole('button', { name: 'Cancel' }).click()
  // the link is the one she had
  await row(page, 'Sara').getByRole('button', { name: 'Share', exact: true }).click()
  await expect(page.locator('[data-link]')).toHaveText(
    'vless://3f0c9a52-7d1e-4b8a-9c44-0e5b2a1d6f73@203.0.113.24:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.example.com&fp=chrome&pbk=x7QnLw4Rk2VtB9yD0sEoUj3HaFcN6mXz8PqIg1KvTbA&sid=a1b2c3d4&type=tcp#Sara',
  )
})

test('Cancel leaves the switches as they were', async ({ page }) => {
  await openSubscriptions(page)
  let puts = 0
  page.on('request', (r) => r.method() === 'PUT' && (puts += 1))
  await pick(page, 'Kian', 'Edit')
  await flipper(page, 'Kian', 'Node 1').click()
  await dialog(page, 'Edit Kian').getByRole('button', { name: 'Cancel' }).click()
  await pick(page, 'Kian', 'Edit')
  await expect(flipper(page, 'Kian', 'Node 1')).toHaveAttribute('aria-checked', 'false')
  expect(puts).toBe(0)
})

test('a switch for the node that is down is accepted, and the dialog says when it takes effect', async ({ page }) => {
  await openSubscriptions(page)
  await pick(page, 'Ali', 'Edit')
  const d = dialog(page, 'Edit Ali')
  await expect(d).not.toContainText('when it is back')
  await flipper(page, 'Ali', 'Node 2').click()
  await expect(d.getByRole('group', { name: 'Switched on for' })).toContainText(/Node 2\s*unreachable\s*· when it is back/)
  await d.getByRole('button', { name: 'Save' }).click()
  await expect(toast(page, 'Ali saved')).toBeVisible()
  await openEditWith(page, 'Ali', 'Node 2', true)
})

test('a switch that fails says why in the dialog, which stays open with what was chosen', async ({ page, request }) => {
  await openSubscriptions(page)
  // the subscription goes away behind the page's back
  expect((await request.delete('/api/subscriptions/1', { headers: PAGE })).ok()).toBe(true)
  await pick(page, 'Sara', 'Edit')
  const d = dialog(page, 'Edit Sara')
  await flipper(page, 'Sara', 'Node 1').click()
  await d.getByRole('button', { name: 'Save' }).click()
  await expect(d.getByRole('alert')).toContainText('It no longer exists. Reload the page.')
  await expect(flipper(page, 'Sara', 'Node 1')).toHaveAttribute('aria-checked', 'false')
  await expect(toast(page, 'Sara saved')).toHaveCount(0)
})

test('nobody can be told apart from unknown: when no node answers, the status is Unknown and the tile has no number', async ({ page }) => {
  // every node down: the hub reports nothing about who is online
  await page.route('**/api/subscriptions', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const list = await (await route.fetch()).json()
    const down = list.map((s: any) => ({ ...s, online: null, nodes: s.nodes.map((n: any) => ({ ...n, online: null, connections: null })) }))
    await route.fulfill({ json: down })
  })
  await openSubscriptions(page)
  await expect(tile(page, 'Online now')).toContainText('–')
  await expect(tile(page, 'Online now')).toContainText('unknown while unreachable')
  await expect(statusDot(page, 'Sara')).toHaveAccessibleName(/^Unknown\..*node unreachable/)
  await expect(row(page, 'Sara')).not.toContainText('Online')
})

test.describe('before there is anything', () => {
  test('with no nodes yet it says to add one first, and the dialog says the subscription can wait for a node', async ({ page, request }) => {
    await reset(request, { fresh: true })
    await page.goto('/#/subscriptions')
    await expect(page.getByRole('heading', { name: 'No subscriptions yet' })).toBeVisible()
    await expect(page.getByText('A subscription is a name with one link for each place it is on. Add one, then share its link.')).toBeVisible()
    await expect(page.getByText('Turn on Local node or add a node first: subscriptions connect through them.')).toBeVisible()
    await expect(tile(page, 'Subscriptions')).toContainText('0 of 10', { useInnerText: true })
    await expect(tile(page, 'Online now')).toContainText('no connections now')
    await page.getByRole('button', { name: 'Add your first subscription' }).click()
    const d = dialog(page, 'Add a subscription')
    await expect(d).toContainText('There are no nodes yet. You can add the subscription now and switch it on for a node later.')
    await expect(d.getByRole('checkbox')).toHaveCount(0)
    await d.getByLabel('Name').fill('Nika')
    await addButton(d).click()
    await expect(toast(page, 'Nika added')).toBeVisible()
    await expect(statusDot(page, 'Nika')).toHaveAccessibleName('Off. on every node')
  })

  test('with nodes but no subscriptions, the empty state offers the first one', async ({ page, request }) => {
    for (let id = 1; id <= 7; id += 1) expect((await request.delete(`/api/subscriptions/${id}`, { headers: PAGE })).ok()).toBe(true)
    await page.goto('/#/subscriptions')
    await expect(page.getByRole('heading', { name: 'No subscriptions yet' })).toBeVisible()
    await expect(page.getByText('add a node first')).toHaveCount(0)
    await expect(tile(page, 'Subscriptions')).toContainText('0 of 10', { useInnerText: true })
    await page.getByRole('button', { name: 'Add your first subscription' }).click()
    await dialog(page, 'Add a subscription').getByLabel('Name').fill('Nika')
    await page.keyboard.press('Enter')
    await expect(toast(page, 'Nika added')).toBeVisible()
    await expect(dialog(page, "Share Nika's link")).toBeVisible()
  })
})

test('a node that finishes installing gets its switch', async ({ page, request }) => {
  // two nodes of three: room for one more, which installs while the page is open
  await reset(request, { nodes: 2, pace: 1 })
  const started = await request.post('/api/nodes', {
    headers: PAGE,
    data: { host: '192.0.2.60', name: 'Node 3', sshPort: 22, sshUser: 'root', password: 'a-password', hostKey: 'SHA256:p2OiwWbYoEAsmmYWEMy1L12ya7lUDzuHYODmtJ18R/w', entryPort: 443 },
  })
  expect(started.status()).toBe(202)
  await openSubscriptions(page)
  // while Node 3 can't take a subscription the Edit dialog leaves it out, and the Add dialog lists it disabled
  await pick(page, 'Sara', 'Edit')
  await expect(flipper(page, 'Sara', 'Node 1')).toBeVisible()
  await expect(flipper(page, 'Sara', 'Node 3')).toHaveCount(0)
  await dialog(page, 'Edit Sara').getByRole('button', { name: 'Cancel' }).click()
  await add(page).click()
  await expect(dialog(page, 'Add a subscription').getByRole('checkbox', { name: 'Node 3 installing' })).toBeDisabled()
  await page.keyboard.press('Escape')

  await expect
    .poll(async () => ((await (await request.get('/api/nodes', { headers: PAGE })).json()) as { name: string; installing?: unknown }[]).find((n) => n.name === 'Node 3')?.installing, {
      timeout: 20000,
    })
    .toBeUndefined()
  await page.reload()
  await flip(page, 'Sara', 'Node 3', true)
  await expect(toast(page, 'Sara saved')).toBeVisible()
  await openEditWith(page, 'Sara', 'Node 3', true)
})
