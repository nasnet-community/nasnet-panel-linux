import type { Page } from '@playwright/test'
import { PAGE, attention, card, chip, dialog, nodeCards, popover, toast, reset, test, expect } from './fixtures'
import { confirmDialog, openTab, overflow, panel, row as statusRow, verdictChip } from './node-helpers'
import { addButton, flip, flipper, isTable, linkText, openEditWith, openSubscriptions, pick, placeTabs, qrPath, row, shownQrPath, statusDot } from './subs'

// Local node: the router's own entry, which subscriptions connect to with no node. The fixture resets
// with it off, so each test here asks for the state it is about.

const ADDR = '198.51.100.24'
const KEY = 'Hq3vT9mXb2KdR7wLpN5sYc8ZfA1eJ4uG6oQ0iVtBnMk'

/** The card of the entry while it is off: no link, a heading and a button. */
const offCard = (page: Page) => page.getByRole('heading', { level: 2, name: 'Local node' }).locator('xpath=ancestor::div[contains(@class, "rounded-lg")][1]')

/** A subscriptions tile of the router's page. */
const tile = (page: Page, label: string) => page.locator('main .grid > div').filter({ hasText: label })

/** The dot in the corner of a card, which says how the place is doing and why. */
const dot = (page: Page, name = 'Local node') => card(page, name).getByRole('button')

type Tab = 'status' | 'subscriptions' | 'events' | 'settings'

async function openRouter(page: Page, tab: Tab = 'status') {
  await page.goto(`/#/router${tab === 'status' ? '' : `/${tab}`}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Local node' })).toBeVisible()
}

/** The port in the page's header, once there is one. */
async function headerPort(page: Page): Promise<string> {
  const port = page.getByText(/^port \d+$/)
  await expect(port).toBeVisible()
  return (await port.innerText()).replace('port ', '')
}

test.describe('the card on the Nodes tab', () => {
  test('is first, off until it is switched on, and then waits for the router to open the port', async ({ page }) => {
    await page.goto('/')
    const off = offCard(page)
    await expect(off.getByRole('button', { name: 'Off', exact: true })).toBeVisible()
    await expect(off).toContainText('Run Xray on this router.')
    // with nodes beside it, it keeps to the size of a card
    await expect(off).not.toContainText('Add a subscription.')
    await expect(card(page, 'Local node')).toHaveCount(0)
    // it comes before the nodes
    await expect(page.locator('main .grid > *').first()).toContainText('Local node')

    await off.getByRole('button', { name: 'Turn on' }).click()
    const d = confirmDialog(page, 'Turn on Local node?')
    await expect(d).toContainText('The router opens one port on the Domestic link')
    await d.getByRole('button', { name: 'Turn on' }).click()
    await expect(toast(page, 'Local node is turning on')).toBeVisible()

    const on = card(page, 'Local node')
    await expect(dot(page)).toHaveAccessibleName('Starting. Waiting for the router to open the port. This takes up to a minute.')
    // the router picks the port, and the card has it once it is open
    await expect(dot(page)).toHaveAccessibleName('Working', { timeout: 15000 })
    await expect(on).toContainText(new RegExp(`${ADDR}:\\d{5}`))
    await expect(on).toContainText('0 subscriptions')
  })

  test('on a first run it is the whole page, with the three steps to a first link', async ({ page, request }) => {
    await reset(request, { fresh: true })
    await page.goto('/')
    const off = offCard(page)
    await expect(off).toContainText('Turn it on.')
    await expect(off).toContainText('Add a subscription.')
    await expect(off).toContainText('Share its link.')
    await expect(off.getByRole('button', { name: 'Turn on' })).toBeVisible()
    // a node is still on offer under it
    await expect(page.getByRole('heading', { name: 'No nodes yet' })).toBeVisible()
  })

  test('says who is online and what it moved while it works, and opens its page', async ({ page, request }) => {
    await reset(request, { local: 'on' })
    await page.goto('/')
    const c = card(page, 'Local node')
    await expect(c).toContainText(`${ADDR}:41873`)
    await expect(c).toContainText('Working')
    await expect(c).toContainText('2 of 5 online')
    await expect(c).toContainText(/1\.\d GB today/)
    // it is not a node: the count of nodes stays what it was
    await expect(nodeCards(page)).toHaveCount(3)
    await c.getByRole('link').click()
    await expect(page).toHaveURL(/#\/router$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Local node' })).toBeVisible()
  })

  test('says what is in the way in each state', async ({ page, request }) => {
    const shows = async (state: Parameters<typeof reset>[1], badge: string, reason: string) => {
      await reset(request, state)
      await page.goto('/')
      await page.reload()
      await expect(dot(page)).toHaveAccessibleName(new RegExp(`^${badge}\\. .`))
      // a tap or a click on the dot says why
      await dot(page).click()
      await expect(popover(page)).toContainText(badge)
      await expect(popover(page)).toContainText(reason)
    }
    await shows({ local: 'nat' }, 'Working', "Forward port 41873 on the router in front to 192.168.1.20, or links can't reach this router.")
    await shows({ local: 'on', entry: 'vpn-offline' }, 'Paused', 'The VPN is down. Links stop until it is back, so nothing leaves another way.')
    await shows({ local: 'on', entry: 'domestic-offline' }, 'Paused', 'The Domestic link is down. Links stop until it is back.')
    await shows({ local: 'no-port' }, 'Needs attention', 'The router has not opened the port')
    await shows({ local: 'no-address' }, 'Needs attention', 'There is no address to put in links')
    await shows({ local: 'from-ddns' }, 'Working', 'Share the links for Local node again')
    await shows({ local: 'target' }, 'Needs attention', 'The router found no Reality target that works')
    await shows({ local: 'bridge-down' }, 'Needs attention', "The router's Xray is not running")
  })
})

test.describe("the router's page", () => {
  test.beforeEach(async ({ request }) => {
    await reset(request, { local: 'on' })
  })

  test('has a header with its address, and the four tabs of a node', async ({ page }) => {
    await openRouter(page)
    const main = page.locator('main')
    await expect(main).toContainText(ADDR)
    await expect(main).toContainText('port 41873')
    await expect(main).toContainText('Xray 26.10.21')
    await expect(main).toContainText(/up 6d 4h/)
    await expect(page.getByRole('tab')).toHaveText(['General', 'Subscriptions', 'Events', 'Settings'])
    await expect(page.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true')
    await expect(attention(page)).toHaveCount(0)
    await openTab(page, 'Events')
    await expect(page).toHaveURL(/#\/router\/events$/)
    await page.getByRole('link', { name: 'All nodes' }).click()
    await expect(page).toHaveURL(/#\/$/)
  })

  test('lists every subscription with how it is doing on the router, and Edit has the switch for it', async ({ page }) => {
    await openRouter(page, 'subscriptions')
    await expect(tile(page, 'On Local node')).toContainText('5 of 7', { useInnerText: true })
    await expect(statusDot(page, 'Mina')).toHaveAccessibleName('Online. 2 connections')
    await expect(statusDot(page, 'Kian')).toHaveAccessibleName('Off')
    if (isTable(page)) await expect(page.getByRole('columnheader')).toHaveText(['Subscription', 'Traffic', 'Traffic limit', 'Days left', 'Actions'])

    // the switch is for this place alone
    await pick(page, 'Kian', 'Edit')
    await expect(dialog(page, 'Edit Kian').getByRole('switch')).toHaveCount(1)
    const sent = page.waitForRequest((r) => r.url().endsWith('/api/subscriptions/7/local') && r.method() === 'PUT')
    await flip(page, 'Kian', 'Local node', true)
    expect((await sent).postDataJSON()).toEqual({ enabled: true })
    await expect(toast(page, 'Kian saved')).toBeVisible()
    await expect(tile(page, 'On Local node')).toContainText('6 of 7', { useInnerText: true })
    await expect(statusDot(page, 'Kian')).not.toHaveAccessibleName('Off')

    await flip(page, 'Kian', 'Local node', false)
    await expect(tile(page, 'On Local node')).toContainText('5 of 7', { useInnerText: true })
    await expect(statusDot(page, 'Kian')).toHaveAccessibleName('Off')
  })

  test("shares a link that carries the router's address and port, and replaces it", async ({ page }) => {
    await openRouter(page, 'subscriptions')
    await row(page, 'Sara').getByRole('button', { name: 'Share' }).click()
    const d = dialog(page, "Share Sara's link")
    await expect(d.locator('[data-link]')).toBeVisible()
    const first = await linkText(page)
    expect(first).toMatch(new RegExp(`^vless://[0-9a-f-]{36}@${ADDR}:41873\\?.*security=reality.*pbk=${KEY}.*#Sara$`))
    expect(await shownQrPath(page)).toBe(qrPath(first))

    await d.getByRole('button', { name: 'Replace this link…' }).click()
    await confirmDialog(page, "Replace Sara's link?").getByRole('button', { name: 'Replace link' }).click()
    await expect(toast(page, 'Sara has a new link')).toBeVisible()
    await expect.poll(() => linkText(page)).not.toBe(first)
    expect(await linkText(page)).toContain(`@${ADDR}:41873?`)
  })

  test('says how it is doing on the General tab, and what happened on the Events tab', async ({ page }) => {
    await openRouter(page, 'status')
    await expect(page.getByRole('heading', { name: 'Everything is working' })).toBeVisible()
    await expect(page.getByText(/Last report/)).toHaveCount(0)
    await expect(verdictChip(page, 'Port', 'open')).toBeVisible()
    await expect(verdictChip(page, 'Reality target', 'set')).toBeVisible()
    await expect(verdictChip(page, "Router's Xray", 'running')).toBeVisible()
    await expect(verdictChip(page, 'VPN', 'WireGuard')).toBeVisible()

    const address = panel(page, 'Address')
    await expect(statusRow(address, 'Address in links')).toContainText(ADDR)
    await expect(statusRow(address, 'Address comes from')).toContainText('The router itself')
    await expect(statusRow(address, 'Port')).toContainText('41873')
    await expect(statusRow(address, 'Public address')).toContainText('198.51.100.24')
    await expect(statusRow(address, 'In front of it')).toContainText('no other router')

    const xray = panel(page, 'Xray')
    await expect(statusRow(xray, 'State')).toContainText('running')
    await expect(statusRow(xray, 'Version')).toContainText('26.10.21')
    // the sample has it leaving through the outbound Paris; leaves-through.spec.ts has the router's VPN
    await expect(statusRow(xray, 'Leaves through')).toContainText('Paris')

    const use = panel(page, 'In use')
    await expect(statusRow(use, 'Online now')).toContainText('2 of 5')
    await expect(statusRow(use, 'Connections now')).toContainText('3')

    await openTab(page, 'Events')
    const events = page.getByRole('region', { name: 'Recent events' })
    await expect(events).toContainText('Subscription switched on')
    await expect(events).toContainText('Port opened')
    await expect(events).toContainText('Turned on')
  })

  test('shows what can be changed on the Settings tab, each with its own button', async ({ page }) => {
    await openRouter(page, 'settings')
    const address = panel(page, 'Address')
    await expect(address).toContainText(ADDR)
    await expect(address).toContainText("the router's own address")
    await expect(address.getByRole('button', { name: 'Change address…' })).toBeEnabled()
    await expect(panel(page, 'Port')).toContainText('Port 41873')
    await expect(panel(page, 'Port')).toContainText('The port on the Domestic link that every link for Local node carries.')
    await expect(panel(page, 'Reality target')).toContainText('www.example.com:443')
    const keys = panel(page, 'Keys')
    await expect(keys.getByText(KEY, { exact: true })).toBeVisible()
    await expect(keys.getByText('9f3a1c7e', { exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Server name' })).toBeVisible()
  })

  test("takes a name or an address of its own for the links, and goes back to the router's address", async ({ page }) => {
    await openRouter(page, 'settings')
    await panel(page, 'Address').getByRole('button', { name: 'Change address…' }).click()
    const d = dialog(page, 'Address in links')
    await expect(d).toContainText("It must point at this router's address on the Domestic link, 198.51.100.24.")
    await expect(d).toContainText('This changes every link for Local node.')
    const save = d.getByRole('button', { name: 'Save and apply' })
    await expect(save).toBeDisabled()
    await d.getByLabel('Name or address', { exact: true }).fill('not a name')
    await expect(d).toContainText('Give a host name, such as home.example.com, or an IPv4 address.')
    await expect(save).toBeDisabled()
    await d.getByLabel('Name or address', { exact: true }).fill('Home.Example.com')
    await save.click()
    await expect(toast(page, 'Links now carry home.example.com')).toBeVisible()
    await expect(d).toBeHidden()
    const address = panel(page, 'Address')
    await expect(address).toContainText('home.example.com')
    await expect(address).toContainText('set by you')

    // a link carries it from then on
    await openTab(page, 'Subscriptions')
    await row(page, 'Sara').getByRole('button', { name: 'Share' }).click()
    await expect(page.locator('[data-link]')).toBeVisible()
    expect(await linkText(page)).toContain('@home.example.com:41873?')
    await dialog(page, "Share Sara's link").getByRole('button', { name: 'Close' }).click()

    await openTab(page, 'Settings')
    await panel(page, 'Address').getByRole('button', { name: 'Change address…' }).click()
    await expect(d).toContainText(`Or go back to the router's own address, ${ADDR}.`)
    await d.getByRole('button', { name: "Use the router's address" }).click()
    await expect(toast(page, "Links now carry the router's own address")).toBeVisible()
    await expect(panel(page, 'Address')).toContainText("the router's own address")

    // an address works as well as a name
    await panel(page, 'Address').getByRole('button', { name: 'Change address…' }).click()
    await d.getByLabel('Name or address', { exact: true }).fill('203.0.113.9')
    await save.click()
    await expect(toast(page, 'Links now carry 203.0.113.9')).toBeVisible()
  })

  test('asks the router for a new port at random, which every link then carries', async ({ page }) => {
    await openRouter(page, 'settings')
    await panel(page, 'Port').getByRole('button', { name: 'Change port…' }).click()
    const d = dialog(page, 'Change the port')
    await expect(d).toContainText('Local node takes subscriptions on port 41873 of the Domestic link now.')
    // five subscriptions are on it, and each gets a new link
    await expect(d).toContainText('5')
    await expect(d).toContainText('subscriptions get new links. Each needs its new link shared again.')
    await d.getByRole('button', { name: 'Pick at random' }).click()
    await expect(toast(page, 'The router is opening a new port')).toBeVisible()
    await expect(d).toBeHidden()
    await expect(attention(page)).toContainText('Local node is starting')
    await expect(page.getByText('Local node is starting')).toHaveCount(0, { timeout: 15000 })
    const port = await headerPort(page)
    expect(port).not.toBe('41873')
    await expect(panel(page, 'Port')).toContainText(`Port ${port}`)
    // a link carries the new port
    await openTab(page, 'Subscriptions')
    await row(page, 'Sara').getByRole('button', { name: 'Share' }).click()
    await expect(page.locator('[data-link]')).toBeVisible()
    expect(await linkText(page)).toContain(`@${ADDR}:${port}?`)
  })

  test('takes a port of your own, which every link then carries', async ({ page }) => {
    await openRouter(page, 'settings')
    await panel(page, 'Port').getByRole('button', { name: 'Change port…' }).click()
    const d = dialog(page, 'Change the port')
    const apply = d.getByRole('button', { name: 'Save and apply' })
    const field = d.getByLabel('Port', { exact: true })
    await expect(d).toContainText('1 to 65535. The router moves to it within a minute, unless another forward on the router uses it.')
    await expect(apply).toBeDisabled()
    for (const bad of ['0', '65536', 'abc']) {
      await field.fill(bad)
      await expect(d).toContainText('Give a port from 1 to 65535.')
      await expect(apply).toBeDisabled()
    }
    await field.fill('41873')
    await expect(d).toContainText('That is the port it uses now.')
    await expect(apply).toBeDisabled()
    await field.fill('443')
    await apply.click()
    await expect(toast(page, 'The router is moving to port 443')).toBeVisible()
    await expect(d).toBeHidden()
    await expect(page.getByText('Local node is starting')).toHaveCount(0, { timeout: 15000 })
    expect(await headerPort(page)).toBe('443')
    await expect(panel(page, 'Port')).toContainText('Port 443')
    await openTab(page, 'Subscriptions')
    await row(page, 'Sara').getByRole('button', { name: 'Share' }).click()
    await expect(page.locator('[data-link]')).toBeVisible()
    expect(await linkText(page)).toContain(`@${ADDR}:443?`)
  })

  test('keeps its port when the one given is forwarded to something else, and says so', async ({ page }) => {
    await openRouter(page, 'settings')
    await panel(page, 'Port').getByRole('button', { name: 'Change port…' }).click()
    const d = dialog(page, 'Change the port')
    await d.getByLabel('Port', { exact: true }).fill('8080')
    await d.getByRole('button', { name: 'Save and apply' }).click()
    await expect(toast(page, 'The router is moving to port 8080')).toBeVisible()
    await expect(page.getByText('Local node is starting')).toHaveCount(0, { timeout: 15000 })
    const port = panel(page, 'Port')
    await expect(port).toContainText('Port 41873')
    await expect(port).toContainText('The router kept this port: port 8080 is already forwarded to something else on it.')
    await openTab(page, 'Events')
    await expect(page.getByRole('region', { name: 'Recent events' })).toContainText('Port already in use')
    // a port at random asked for next takes the note away
    await openTab(page, 'Settings')
    await panel(page, 'Port').getByRole('button', { name: 'Change port…' }).click()
    await dialog(page, 'Change the port').getByRole('button', { name: 'Pick at random' }).click()
    await expect(page.getByText('Local node is starting')).toHaveCount(0, { timeout: 15000 })
    await expect(panel(page, 'Port')).not.toContainText('already forwarded')
  })

  test('with a router script from before, only picks a port at random', async ({ page, request }) => {
    await reset(request, { local: 'random-only' })
    await openRouter(page, 'settings')
    await panel(page, 'Port').getByRole('button', { name: 'Change port…' }).click()
    const d = dialog(page, 'Change the port')
    await expect(d).toContainText("The router's side of the plugin can only pick a port at random. Update the plugin to give one of your own.")
    await expect(d.getByLabel('Port', { exact: true })).toBeDisabled()
    await expect(d.getByRole('button', { name: 'Save and apply' })).toBeDisabled()
    await expect(d.getByRole('button', { name: 'Pick at random' })).toBeEnabled()
  })

  test('changes the Reality target once the router has checked it, or leaves the choice to the router', async ({ page }) => {
    await openRouter(page, 'settings')
    const open = () => panel(page, 'Reality target').getByRole('button', { name: 'Change Reality target…' }).click()
    await open()
    const d = dialog(page, 'Change the Reality target')
    const apply = d.getByRole('button', { name: 'Save and apply' })
    await expect(d).toContainText('The router checks it before anything changes.')
    await expect(apply).toBeDisabled()

    await d.getByLabel('Reality target').fill('fail.example.com:443')
    await d.getByRole('button', { name: 'Check', exact: true }).click()
    await expect(d.getByRole('status')).toContainText('failing')
    await expect(apply).toBeDisabled()

    await d.getByLabel('Reality target').fill('www.example.net')
    await d.getByRole('button', { name: 'Check', exact: true }).click()
    await expect(d.getByRole('status')).toContainText('working')
    await expect(d.getByRole('status')).toContainText('checked from this router')
    await apply.click()
    await expect(toast(page, 'Reality target changed to www.example.net:443')).toBeVisible()
    await expect(panel(page, 'Reality target')).toContainText('www.example.net:443')

    await open()
    await d.getByRole('button', { name: 'Let the router choose' }).click()
    await expect(toast(page, 'The router is choosing a Reality target')).toBeVisible()
    await expect(panel(page, 'Reality target')).toContainText('www.example.org:443')
  })

  test('rotates the keys from its header, after saying how many links change', async ({ page }) => {
    await openRouter(page, 'settings')
    await page.getByRole('group', { name: 'Local node actions' }).getByRole('button', { name: 'Rotate keys' }).click()
    const d = confirmDialog(page, 'Rotate the keys on Local node?')
    await expect(d).toContainText('subscriptions get new links.')
    await d.getByRole('button', { name: 'Rotate keys' }).click()
    await expect(toast(page, 'Keys rotated on Local node')).toBeVisible()
    await expect(panel(page, 'Keys').getByText(KEY, { exact: true })).toHaveCount(0)
  })

  test('asks for a new port from its header too', async ({ page }) => {
    await openRouter(page)
    await page.getByRole('group', { name: 'Local node actions' }).getByRole('button', { name: 'New port' }).click()
    await expect(dialog(page, 'Change the port')).toContainText('Local node takes subscriptions on port 41873 of the Domestic link now.')
  })

  test('takes a server name of its own, after a confirmation', async ({ page }) => {
    await openRouter(page, 'settings')
    await page.getByLabel('Same as the Reality target').uncheck()
    await page.getByLabel('Server name', { exact: true }).fill('cdn.example.com')
    await page.getByRole('button', { name: 'Save server name…' }).click()
    const d = confirmDialog(page, 'Change the server name on Local node?')
    await expect(d).toContainText('The server name becomes cdn.example.com.')
    await d.getByRole('button', { name: 'Change server name' }).click()
    await expect(toast(page, 'Server name changed on Local node')).toBeVisible()
    // the form starts again from what the entry has now
    await expect(page.getByLabel('Same as the Reality target')).not.toBeChecked()
    await expect(page.getByLabel('Server name', { exact: true })).toHaveValue('cdn.example.com')
  })

  test('turns off and on again with the same port, keys and switches', async ({ page }) => {
    await openRouter(page, 'settings')
    await page.getByRole('button', { name: 'Turn off', exact: true }).click()
    const d = confirmDialog(page, 'Turn off Local node?')
    await expect(d).toContainText('subscriptions lose their links here until Local node is on again.')
    await expect(d).toContainText('turning it on again brings back the same links')
    await d.getByRole('button', { name: 'Turn off' }).click()
    await expect(toast(page, 'Local node is off')).toBeVisible()

    // off, it has no tabs: only what it is and the way to turn it on
    await expect(page.getByRole('tab')).toHaveCount(0)
    await expect(page.locator('main')).toContainText('Run Xray on this router.')
    await page.getByRole('button', { name: 'Turn on' }).click()
    await confirmDialog(page, 'Turn on Local node?').getByRole('button', { name: 'Turn on' }).click()
    await expect(page.getByRole('tab', { name: 'Subscriptions' })).toBeVisible()
    expect(await headerPort(page)).toBe('41873')
    await openTab(page, 'Subscriptions')
    await expect(statusDot(page, 'Kian')).toHaveAccessibleName('Off')
    await openEditWith(page, 'Kian', 'Local node', false)
    await openEditWith(page, 'Sara', 'Local node', true)
    await dialog(page, 'Edit Sara').getByRole('button', { name: 'Cancel' }).click()
    await openTab(page, 'Settings')
    await expect(panel(page, 'Keys').getByText(KEY, { exact: true })).toBeVisible()
  })
})

test.describe('what is in the way', () => {
  test('a router with no address for links offers to set one', async ({ page, request }) => {
    await reset(request, { local: 'no-address' })
    await openRouter(page)
    const note = attention(page)
    await expect(note).toContainText('There is no address to put in links')
    await expect(note).toContainText("that router's public address isn't known")
    await note.getByRole('button', { name: 'Set an address…' }).click()
    const d = dialog(page, 'Address in links')
    await d.getByLabel('Name or address', { exact: true }).fill('home.example.com')
    await d.getByRole('button', { name: 'Save and apply' }).click()
    await expect(attention(page)).toHaveCount(0)
    await expect(page.locator('main')).toContainText('home.example.com')
  })

  test('a router that found no Reality target offers to set one', async ({ page, request }) => {
    await reset(request, { local: 'target' })
    await openRouter(page, 'status')
    const note = attention(page)
    await expect(note).toContainText('The router found no Reality target that works')
    await expect(note).toContainText('None of the 6 sites tried works as a Reality target from this router. It tries again in a few minutes.')
    await expect(page.getByRole('heading', { name: "Subscriptions can't connect right now" })).toBeVisible()
    await expect(verdictChip(page, 'Reality target', 'none works')).toBeVisible()
    await note.getByRole('button', { name: 'Set a Reality target…' }).click()
    const d = dialog(page, 'Change the Reality target')
    await d.getByLabel('Reality target').fill('www.example.net:443')
    await d.getByRole('button', { name: 'Check', exact: true }).click()
    await d.getByRole('button', { name: 'Save and apply' }).click()
    await expect(attention(page)).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Everything is working' })).toBeVisible()
  })

  test('a paused router points at the first page, which says what is missing', async ({ page, request }) => {
    await reset(request, { local: 'on', entry: 'vpn-offline' })
    await openRouter(page, 'subscriptions')
    const note = attention(page)
    await expect(note).toContainText('Local node is paused')
    await expect(note).toContainText('The VPN is down.')
    // who is online isn't known while nothing gets through
    await expect(statusDot(page, 'Mina')).toHaveAccessibleName('Unknown. Local node is not working')
    await note.getByRole('button', { name: 'Open the first page' }).click()
    await expect(page).toHaveURL(/#\/$/)
    await expect(chip(page, 'VPN', 'offline')).toBeVisible()
    await expect(attention(page)).toContainText('The VPN is offline')
  })

  test("a router whose port isn't open keeps a switch for later, and has no link to share yet", async ({ page, request }) => {
    await reset(request, { local: 'no-port' })
    await openRouter(page, 'subscriptions')
    await expect(attention(page)).toContainText('The router has not opened the port')
    await expect(attention(page)).toContainText("Check that the Domestic link is up and that this plugin's script is still on the router.")
    // a switch that is on waits for the router, and says so
    await openEditWith(page, 'Sara', 'Local node', true)
    await expect(dialog(page, 'Edit Sara')).toContainText('when it is back')
    await dialog(page, 'Edit Sara').getByRole('button', { name: 'Cancel' }).click()
    await flip(page, 'Kian', 'Local node', true)
    await expect(toast(page, 'Kian saved')).toBeVisible()
    await openEditWith(page, 'Kian', 'Local node', true)
    await expect(dialog(page, 'Edit Kian')).toContainText('when it is back')
    await dialog(page, 'Edit Kian').getByRole('button', { name: 'Cancel' }).click()
    await row(page, 'Sara').getByRole('button', { name: 'Share' }).click()
    const d = dialog(page, "Share Sara's link")
    await expect(d.getByRole('alert')).toContainText('Local node has no port or no address to put in a link yet.')
    await expect(d.getByRole('button', { name: 'Copy link' })).toBeDisabled()
  })

  test('behind another router it works, and says which port to forward', async ({ page, request }) => {
    await reset(request, { local: 'nat' })
    await openRouter(page, 'status')
    await expect(attention(page)).toContainText('Local node sits behind another router')
    await expect(page.getByRole('heading', { name: 'Working, with 1 warning' })).toBeVisible()
    await expect(statusRow(panel(page, 'Address'), 'In front of it')).toContainText('another router')
    await expect(statusRow(panel(page, 'Address'), 'On the Domestic link')).toContainText('192.168.1.20')
    // its links carry the public address, which the router in front has
    await expect(statusRow(panel(page, 'Address'), 'Address in links')).toContainText(ADDR)
    await expect(statusRow(panel(page, 'Address'), 'Address comes from')).toContainText('IP Cloud, last seen')
  })

  test('links shared with the IP Cloud name have to be shared again, until the person says they were', async ({ page, request }) => {
    await reset(request, { local: 'from-ddns' })
    await openRouter(page, 'status')
    const note = attention(page)
    await expect(note).toContainText('Share the links for Local node again')
    await expect(note).toContainText(`Links now carry ${ADDR}.`)
    await expect(page.getByRole('heading', { name: 'Working, with 1 warning' })).toBeVisible()
    await note.getByRole('button', { name: 'Open subscriptions' }).click()
    await expect(page.getByRole('tab', { name: 'Subscriptions' })).toHaveAttribute('aria-selected', 'true')
    await attention(page).getByRole('button', { name: 'I shared them' }).click()
    await expect(attention(page)).toHaveCount(0)
    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Local node' })).toBeVisible()
    await expect(attention(page)).toHaveCount(0)
  })

  test('a new address says which one the shared links carry', async ({ page, request }) => {
    await reset(request, { local: 'moved' })
    await openRouter(page)
    await expect(attention(page)).toContainText(`The router's address changed from 198.51.100.7 to ${ADDR}.`)
  })
})

test.describe('the Subscriptions tab', () => {
  test.beforeEach(async ({ request }) => {
    await reset(request, { local: 'on' })
  })

  test('has a switch for the router before the nodes, and counts who is online on it', async ({ page }) => {
    await openSubscriptions(page)
    await expect(page.locator('main')).toContainText('on Local node and Node 1')
    await expect(statusDot(page, 'Mina')).toHaveAccessibleName(/on Local node/)
    await pick(page, 'Kian', 'Edit')
    const d = dialog(page, 'Edit Kian')
    // under the one heading for the places, the router comes first
    const names = await d.getByRole('group', { name: 'Switched on for' }).getByRole('switch').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
    expect(names).toEqual(['Kian on Local node', 'Kian on Node 1', 'Kian on Node 2'])
    await expect(flipper(page, 'Kian', 'Local node')).toHaveAttribute('aria-checked', 'false')
    await flipper(page, 'Kian', 'Local node').click()
    const sent = page.waitForRequest((r) => r.url().endsWith('/api/subscriptions/7/local') && r.method() === 'PUT')
    await d.getByRole('button', { name: 'Save' }).click()
    expect((await sent).postDataJSON()).toEqual({ enabled: true })
    await expect(toast(page, 'Kian saved')).toBeVisible()
    await openEditWith(page, 'Kian', 'Local node', true)
    // the node's switch beside it is as it was
    await expect(flipper(page, 'Kian', 'Node 1')).toHaveAttribute('aria-checked', 'false')
  })

  test("shares the router's link first, beside the nodes'", async ({ page }) => {
    await openSubscriptions(page)
    await row(page, 'Sara').getByRole('button', { name: 'Share' }).click()
    const d = dialog(page, "Share Sara's links")
    const places = placeTabs(d)
    await expect(places).toHaveText(['Local node', /^Node 1/, /^Node 2/])
    await expect(places.first()).toHaveAttribute('aria-selected', 'true')
    await expect(d.locator('[data-link]')).toBeVisible()
    expect(await linkText(page)).toContain(`@${ADDR}:41873?`)
    // the router's link works at home too, and the dialog says so for it alone
    await expect(d).toContainText('Works away from home and on your own Wi-Fi.')
    await places.nth(1).click()
    await expect.poll(() => linkText(page)).toContain('@203.0.113.24:443?')
    await expect(d).not.toContainText('Works away from home')
    await expect(d.getByRole('button', { name: 'Copy all 3 links' })).toBeVisible()
  })

  test('shows where each subscription is connected, from the dot before its name', async ({ page }) => {
    await openSubscriptions(page)
    await expect(statusDot(page, 'Mina')).toHaveAccessibleName('Online. on Local node · 2 connections')
    await expect(statusDot(page, 'Sara')).toHaveAccessibleName('Online. on Node 1 · 3 connections')
    await statusDot(page, 'Mina').click()
    await expect(popover(page)).toContainText('on Local node · 2 connections')
  })

  test('adds a subscription that connects through the router, and shares its link at once', async ({ page, request }) => {
    await openSubscriptions(page)
    await page.getByRole('button', { name: 'Add subscription' }).click()
    const d = dialog(page, 'Add a subscription')
    const through = d.getByRole('group', { name: 'Connects through' })
    await expect(through.getByLabel(/^Local node/)).toBeChecked()
    await expect(through).toContainText('no server needed')
    await expect(through).toContainText('Each place gives it its own link.')
    // only the router: the nodes are left out
    await through.getByLabel(/^Node 1/).uncheck()
    await d.getByLabel('Name').fill('Tara')
    await expect(addButton(d)).toHaveText('Add and share')
    await addButton(d).click()
    await expect(toast(page, 'Tara added')).toBeVisible()
    const share = dialog(page, "Share Tara's link")
    await expect(share.locator('[data-link]')).toBeVisible()
    expect(await linkText(page)).toMatch(new RegExp(`@${ADDR}:41873\\?.*#Tara$`))

    const list = await (await request.get('/api/subscriptions', { headers: PAGE })).json()
    const tara = list.find((x: { name: string }) => x.name === 'Tara')
    expect(tara.local.enabled).toBe(true)
    expect(tara.nodes.filter((n: { enabled: boolean }) => n.enabled)).toEqual([])
  })

  test('leaves the router out of a new subscription while it is not working', async ({ page, request }) => {
    await reset(request, { local: 'no-port' })
    await openSubscriptions(page)
    await page.getByRole('button', { name: 'Add subscription' }).click()
    const through = dialog(page, 'Add a subscription').getByRole('group', { name: 'Connects through' })
    await expect(through.getByLabel(/^Local node/)).not.toBeChecked()
    await expect(through).toContainText('Local node not working')
    await expect(through.getByLabel(/^Node 1/)).toBeChecked()
  })

  test('offers the router from a node page too', async ({ page }) => {
    await page.goto('/#/nodes/1/subscriptions')
    await page.getByRole('button', { name: 'Add subscription' }).click()
    await expect(dialog(page, 'Add a subscription').getByRole('group', { name: 'Connects through' }).getByLabel(/^Local node/)).toBeChecked()
  })

  test('has no switch and no choice for a router that is switched off', async ({ page, request }) => {
    await reset(request)
    await openSubscriptions(page)
    await pick(page, 'Sara', 'Edit')
    await expect(flipper(page, 'Sara', 'Node 1')).toBeVisible()
    await expect(page.getByRole('switch', { name: /on Local node$/ })).toHaveCount(0)
    await dialog(page, 'Edit Sara').getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Add subscription' }).click()
    const d = dialog(page, 'Add a subscription')
    await expect(d.getByRole('group', { name: 'On these nodes' })).toBeVisible()
    await expect(d).not.toContainText('Local node')
  })
})

test.describe('the rest of the page', () => {
  test.beforeEach(async ({ request }) => {
    await reset(request, { local: 'on' })
  })

  test('reads in Persian', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('remote-nodes.language', 'fa'))
    await page.goto('/')
    const c = card(page, 'نود محلی')
    await expect(dot(page, 'نود محلی')).toHaveAccessibleName('در حال کار')
    await expect(c).toContainText('۲ از ۵ آنلاین')
    await c.getByRole('link').click()
    await expect(page.getByRole('heading', { level: 1, name: 'نود محلی' })).toBeVisible()
    await expect(page.locator('main')).toContainText('پورت 41873')
    await openTab(page, 'Settings')
    await expect(page.locator('main')).toContainText('آدرسی که همهٔ لینک‌های نود محلی دارند.')
    await expect(page.locator('main')).toContainText('آدرس خود روتر')
    await openTab(page, 'General')
    await expect(page.getByRole('heading', { name: 'همه‌چیز کار می‌کند' })).toBeVisible()
    // the sample leaves through the outbound Paris; leaves-through.spec.ts has the router's VPN
    await expect(page.locator('dt').filter({ hasText: /^خروج از$/ }).locator('xpath=..')).toContainText('Paris')
  })

  test('fits the window on every tab', async ({ page }) => {
    for (const tab of ['status', 'subscriptions', 'events', 'settings'] as const) {
      await openRouter(page, tab)
      expect(await overflow(page), tab).toBe(0)
    }
    await page.goto('/')
    await expect(card(page, 'Local node')).toBeVisible()
    expect(await overflow(page)).toBe(0)
  })

  test('leaves the entry as it was', async ({ page }) => {
    await page.goto('/')
    await expect(chip(page, "Router's Xray", 'running')).toBeVisible()
  })
})

test.describe('an old foreign Reality target', () => {
  test('says the router replaces it', async ({ page, request }) => {
    await reset(request, { local: 'legacy' })
    await openRouter(page, 'settings')
    await expect(page.getByText('An old default, abroad', { exact: true })).toBeVisible()
    await expect(page.getByText(/^It's abroad, so Local node's links stop working when international traffic is cut\./)).toBeVisible()
  })

  test('says why it hasn\'t been replaced when nothing keeps the links', async ({ page, request }) => {
    await reset(request, { local: 'unkept' })
    await openRouter(page, 'settings')
    await expect(page.getByText(/^No popular Iranian site found keeps the links you shared working/)).toBeVisible()
  })

  test('once replaced, the old name is kept until told otherwise', async ({ page, request }) => {
    await reset(request, { local: 'kept' })
    await openRouter(page, 'settings')
    await expect(page.getByText('A popular Iranian site', { exact: true })).toBeVisible()
    const kept = page.getByText('Links shared before the target changed still use www.google.com.', { exact: true })
    await expect(kept).toBeVisible()
    await page.getByRole('button', { name: 'Stop accepting it' }).click()
    const d = confirmDialog(page, 'Stop accepting www.google.com on Local node?')
    await expect(d).toContainText('Share the new links first.')
    await d.getByRole('button', { name: 'Stop accepting' }).click()
    await expect(toast(page, 'Local node no longer accepts the old server names')).toBeVisible()
    await expect(kept).toHaveCount(0)
  })
})
