import { attention, card, chip, entryIs, nodeCards, popover, reset, test, expect } from './fixtures'

const tooltip = (page: import('@playwright/test').Page) => page.getByRole('tooltip')

test('the Nodes tab shows a node that works, one that is down and one being installed', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('tab', { name: 'Nodes' })).toHaveAttribute('aria-selected', 'true')

  const one = card(page, 'Node 1')
  await expect(one).toContainText('203.0.113.24')
  await expect(one).toContainText('Working')
  await expect(one).toContainText('3 of 6 online')
  await expect(one).toContainText('4.1 GB today')
  await expect(one).not.toContainText('Update available')

  const two = card(page, 'Node 2')
  await expect(two).toContainText('198.51.100.7')
  await expect(two).toContainText('Unreachable')
  // its agent can't say who is online, so it counts subscriptions
  await expect(two).toContainText('4 subscriptions')
  await expect(two).toContainText('0 B today')
  await expect(two).toContainText(/Not reachable since .+ \(22 minutes ago\)/)
  await expect(two).toContainText('Update available')

  const three = card(page, 'Node 3')
  await expect(three).toContainText('192.0.2.41')
  await expect(three).toContainText('Installing')
  await expect(three).toContainText('Step 10 of 15 · Upload Xray 26.10.21 · 62%')
  await expect(three).toContainText('started 1 minute ago')
  await expect(three).not.toContainText('Update available')
})

test('the header shows the version, and the install running in the job tray', async ({ page, isMobile }) => {
  await page.goto('/')
  const tray = page.getByRole('button', { name: 'Installing Node 3' })
  await expect(tray).toBeVisible()
  // phones have room for a count only
  if (isMobile) await expect(tray).toHaveText('1', { useInnerText: true })
  await expect(page.locator('footer')).toContainText('V2ray/Xray v0.1.0')
  await tray.click()
  const jobs = page.getByRole('region', { name: 'Jobs' })
  await expect(jobs).toContainText('Installing Node 3')
  await expect(jobs).toContainText(/Step 10 of 15 · \d+:\d\d/)
  await expect(jobs).toContainText('Upload Xray 26.10.21 · 62% · 8.4 of 13.6 MB')
  await expect(jobs).toContainText('Recent')
  await expect(jobs).toContainText('Node 2 added')
  await expect(jobs).toContainText(/3 days ago · took 2:48/)
  await expect(jobs).toContainText('Agent updated · Node 1')
  // Open shows the job's own dialog, steps and all
  await jobs.getByRole('button', { name: 'Open' }).first().click()
  const d = page.getByRole('dialog', { name: 'Installing Node 3' })
  await expect(d).toContainText('Check the server')
  await expect(d).toContainText('62% · 8.4 of 13.6 MB')
})

test('the chips on top say the entry is on, with what it rests on', async ({ page }) => {
  await page.goto('/')
  await expect(entryIs(page, 'Entry is on')).toBeVisible()
  await expect(chip(page, 'Domestic link', 'online')).toBeVisible()
  await expect(chip(page, 'VPN', 'WireGuard')).toBeVisible()
  await expect(chip(page, "Router's Xray", 'running')).toBeVisible()
  await expect(attention(page)).toHaveCount(0)
})

test('at the limit, the dashed Add node box is disabled and its popover says why', async ({ page, isMobile }) => {
  await page.goto('/')
  await expect(nodeCards(page)).toHaveCount(3)
  // no count and no badge: the box after the last card says it all
  await expect(page.getByText('3 of 3 nodes')).toHaveCount(0)
  await expect(page.getByText('Limit reached')).toHaveCount(0)
  const add = page.getByRole('button', { name: 'Add node' })
  // the last thing in the grid, after the cards
  expect(await add.evaluate((b) => b.parentElement!.parentElement!.lastElementChild === b.parentElement)).toBe(true)
  // aria-disabled, not disabled: it can take focus, so keyboards and touch can reach the reason
  await expect(add).toHaveAttribute('aria-disabled', 'true')
  await expect(add).toHaveAttribute('aria-describedby', 'cap-tip')
  await expect(tooltip(page)).toBeHidden()

  if (!isMobile) {
    await add.hover()
    await expect(tooltip(page)).toBeVisible()
    await expect(tooltip(page)).toContainText("This router runs at most 3 nodes. Each node's tunnel uses router memory. Remove one to add another.")
    await page.mouse.move(2, 2)
    await expect(tooltip(page)).toBeHidden()
  }

  // by keyboard: Tab from the last card's status dot lands on the button
  await card(page, 'Node 3').getByRole('button').focus()
  await page.keyboard.press('Tab')
  await expect(add).toBeFocused()
  await expect(tooltip(page)).toBeVisible()
  await expect(add).toHaveAccessibleDescription(/This router runs at most 3 nodes/)
  await page.keyboard.press('Tab')
  await expect(tooltip(page)).toBeHidden()

  // pressing it does nothing but keep the reason in view
  await add.click({ force: true })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tooltip(page)).toBeVisible()

  // the popover stays on the screen, whatever the width
  const tip = (await tooltip(page).boundingBox())!
  const width = page.viewportSize()!.width
  expect(tip.x).toBeGreaterThanOrEqual(0)
  expect(tip.x + tip.width).toBeLessThanOrEqual(width)
})

test('with room left the Add node box is live', async ({ page, request }) => {
  await reset(request, { nodes: 2 })
  await page.goto('/')
  await expect(nodeCards(page)).toHaveCount(2)
  const add = page.getByRole('button', { name: 'Add node' })
  await expect(add).not.toHaveAttribute('aria-disabled', 'true')
  await expect(add).not.toHaveAttribute('aria-describedby', /.+/)
})

test('a router capped at one node says so in the singular', async ({ page, request }) => {
  await reset(request, { nodes: 1, maxNodes: 1 })
  await page.goto('/')
  await expect(nodeCards(page)).toHaveCount(1)
  await page.getByRole('button', { name: 'Add node' }).focus()
  await expect(tooltip(page)).toContainText('This router runs at most 1 node.')
})

test('opens a node from its card, switches its tabs and comes back', async ({ page }) => {
  await page.goto('/')
  await card(page, 'Node 2').click()
  await expect(page).toHaveURL(/#\/nodes\/2$/)
  await expect(page.getByRole('heading', { name: 'Node 2' })).toBeVisible()
  await expect(page.getByText('198.51.100.7', { exact: true })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('tab', { name: 'Subscriptions' }).click()
  await expect(page).toHaveURL(/#\/nodes\/2\/subscriptions$/)
  await page.getByRole('tab', { name: 'Events' }).click()
  await expect(page).toHaveURL(/#\/nodes\/2\/events$/)
  await page.getByRole('tab', { name: 'Settings' }).click()
  await expect(page).toHaveURL(/#\/nodes\/2\/settings$/)
  // the address works as a link: straight to a tab
  await page.goto('/#/nodes/1/subscriptions')
  await expect(page.getByRole('heading', { name: 'Node 1' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Subscriptions' })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('link', { name: 'All nodes' }).click()
  await expect(page).toHaveURL(/#\/$/)
  await expect(card(page, 'Node 1')).toBeVisible()
})

test('a node that does not exist says so', async ({ page }) => {
  await page.goto('/#/nodes/99')
  await expect(page.getByRole('alert')).toContainText('It no longer exists. Reload the page.')
})

test('the root tabs go by address', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('tab', { name: 'Subscriptions' }).click()
  await expect(page).toHaveURL(/#\/subscriptions$/)
  await expect(page.getByRole('tab', { name: 'Subscriptions' })).toHaveAttribute('aria-selected', 'true')
  await page.reload()
  await expect(page.getByRole('tab', { name: 'Subscriptions' })).toHaveAttribute('aria-selected', 'true')
  await page.getByRole('tab', { name: 'Backup' }).click()
  await expect(page).toHaveURL(/#\/backup$/)
  await page.getByRole('link', { name: /V2ray\/Xray/ }).click()
  await expect(page.getByRole('tab', { name: 'Nodes' })).toHaveAttribute('aria-selected', 'true')
  // the entry's chips stay above every tab
  await expect(entryIs(page, 'Entry is on')).toBeVisible()
})

test('arrow keys move between the tabs', async ({ page, isMobile }) => {
  await page.goto('/')
  // a column beside the page on a wide screen, a row on a phone
  await expect(page.getByRole('tablist')).toHaveAttribute('aria-orientation', isMobile ? 'horizontal' : 'vertical')
  const next = isMobile ? 'ArrowRight' : 'ArrowDown'
  await page.getByRole('tab', { name: 'Nodes' }).focus()
  await page.keyboard.press(next)
  await expect(page).toHaveURL(/#\/subscriptions$/)
  await expect(page.getByRole('tab', { name: 'Subscriptions' })).toBeFocused()
  await page.keyboard.press('End')
  await expect(page).toHaveURL(/#\/backup$/)
  await page.keyboard.press(next)
  await expect(page.getByRole('tab', { name: 'Nodes' })).toHaveAttribute('aria-selected', 'true')
})

test('the user guide link sits at the bottom, just above the footer, with room above it', async ({ page }) => {
  await page.goto('/')
  await expect(nodeCards(page)).toHaveCount(3)
  const guide = (await page.getByRole('link', { name: 'Read the user guide' }).boundingBox())!
  const footer = (await page.locator('footer').boundingBox())!
  const grid = (await page.getByRole('button', { name: 'Add node' }).boundingBox())!
  expect(footer.y - (guide.y + guide.height)).toBeLessThanOrEqual(32)
  expect(guide.y - (grid.y + grid.height)).toBeGreaterThanOrEqual(48)
})

test('a card\'s status dot says in words how the node is doing, for the mouse, the keyboard and a tap', async ({ page, isMobile }) => {
  await page.goto('/')
  const dot = card(page, 'Node 2').getByRole('button')
  await expect(dot).toHaveAccessibleName(/^Unreachable\. Not reachable since .+ \(22 minutes ago\)$/)
  if (isMobile) await dot.tap()
  else await dot.hover()
  await expect(popover(page)).toContainText('Not reachable since')
  // a click keeps it open, and it doesn't open the node behind it
  if (!isMobile) await dot.click()
  await expect(popover(page)).toBeVisible()
  await expect(page).toHaveURL(/\/(#\/)?$/)
  await page.keyboard.press('Escape')
  await expect(popover(page)).toHaveCount(0)
  if (isMobile) return
  await page.mouse.move(2, 2)
  await card(page, 'Node 2').getByRole('link').focus()
  await page.keyboard.press('Tab')
  await expect(popover(page)).toContainText('Unreachable')
})

test('a long router name does not widen the page on a narrow phone', async ({ page, request }) => {
  await reset(request, { local: 'on' })
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  await expect(card(page, 'Local node')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  // and all four tabs are in sight, but for the pixel of their edge that lies over the line below them
  for (const name of ['Nodes', 'Subscriptions', 'Outbounds', 'Backup']) await expect(page.getByRole('tab', { name })).toBeInViewport({ ratio: 0.95 })
})
