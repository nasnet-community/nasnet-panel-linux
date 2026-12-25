import type { Page } from '@playwright/test'
import { attention, dialog, expect, settled, test } from './fixtures'
import { openNode, openTab, overflow, panel, setNode, start } from './node-helpers'

// These only mean something at phone width; the other specs run there too, as the same flows.
test.beforeEach(({ isMobile }) => {
  test.skip(!isMobile, 'phone width only')
})

const height = async (page: Page, name: string | RegExp, role: 'button' | 'link' | 'tab' | 'textbox' | 'checkbox' = 'button') => (await page.getByRole(role, { name }).first().boundingBox())!.height

test('no page of the node or the router settings scrolls sideways, in either language and in trouble', async ({ page, request }) => {
  const paths = [1, 2].flatMap((id) => ['', '/subscriptions', '/events', '/settings'].map((tab) => `/#/nodes/${id}${tab}`)).concat('/#/nodes/3', '/#/backup')
  for (const lang of ['en', 'fa']) {
    await page.addInitScript((l) => localStorage.setItem('remote-nodes.language', l), lang)
    for (const path of paths) {
      await page.goto(path)
      await page.reload()
      await expect(page.getByRole('tablist').first()).toBeVisible()
      expect(await overflow(page), `${path} in ${lang}`).toBeLessThanOrEqual(0)
    }
    await setNode(request, { id: 1, xrayVersion: '26.10.18', crash: true, notApplied: 'xray -test failed: a rather long message about a port that is already in use on the node' })
    for (const path of ['/#/nodes/1', '/#/nodes/1/subscriptions', '/#/nodes/1/events', '/#/nodes/1/settings']) {
      await page.goto(path)
      await page.reload()
      await expect(page.getByRole('tablist').first()).toBeVisible()
      expect(await overflow(page), `${path} in trouble in ${lang}`).toBeLessThanOrEqual(0)
    }
  }
})

test('a name as long as a name can be does not push the page or its dialogs sideways', async ({ page }) => {
  // the longest name the hub takes
  const long = 'A'.repeat(64)
  await openNode(page, 1)
  await start(page, 'rename')
  await dialog(page, 'Rename node').getByLabel('Name').fill(long)
  await dialog(page, 'Rename node').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('heading', { level: 1, name: long })).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  for (const tab of ['Subscriptions', 'Events', 'Settings'] as const) {
    await openTab(page, tab)
    expect(await overflow(page), tab).toBeLessThanOrEqual(0)
  }
  // a confirmation that carries the name
  await page.getByRole('button', { name: 'Rotate keys…' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText(long)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  await settled(confirm)
  const box = (await confirm.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1)
  // and the title stays inside the sheet
  const title = (await confirm.getByRole('heading').boundingBox())!
  expect(title.x + title.width).toBeLessThanOrEqual(box.x + box.width + 1)
})

test('the controls of the node page are big enough to tap', async ({ page, request }) => {
  await setNode(request, { id: 1, xrayVersion: '26.10.18' })
  await openNode(page, 1)
  expect(await height(page, 'Check for updates')).toBeGreaterThanOrEqual(44)
  for (const name of ['Remove', 'Rename node']) expect(await height(page, name), name).toBeGreaterThanOrEqual(44)
  for (const name of ['General', 'Subscriptions', 'Events', 'Settings']) expect(await height(page, name, 'tab')).toBeGreaterThanOrEqual(44)
  expect(await attention(page).getByRole('button', { name: 'Update Xray' }).boundingBox().then((b) => b!.height)).toBeGreaterThanOrEqual(44)
  // the update chip looks small but its touch area reaches 44 px: a point 9 px above it still lands on it
  const chip = page.getByRole('button', { name: 'Update to 26.10.21', exact: true })
  const b = (await chip.boundingBox())!
  expect(b.height).toBeLessThan(30)
  const lands = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent ?? '', [b.x + b.width / 2, b.y - 9])
  expect(lands).toContain('Update to 26.10.21')

  await page.getByRole('tab', { name: 'Settings' }).click()
  for (const name of ['Change port…', 'Change Reality target…', 'Rotate keys…', 'Renew now']) expect(await height(page, name)).toBeGreaterThanOrEqual(44)
  for (const name of ['Copy public key', 'Copy short ID']) {
    const copy = (await page.getByRole('button', { name }).boundingBox())!
    expect(copy.height).toBeGreaterThanOrEqual(44)
    expect(copy.width).toBeGreaterThanOrEqual(44)
  }
  expect((await page.getByLabel('Same as the Reality target').locator('xpath=..').boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect(await height(page, 'Server name', 'textbox')).toBeGreaterThanOrEqual(44)
})

test('the backup controls are big enough to tap too', async ({ page }) => {
  await page.goto('/#/backup')
  await expect(panel(page, 'Backup')).toBeVisible()
  expect(await height(page, 'Export backup')).toBeGreaterThanOrEqual(44)
  expect(await height(page, 'Import…')).toBeGreaterThanOrEqual(44)
  expect(await height(page, 'Passphrase', 'textbox')).toBeGreaterThanOrEqual(44)
})

test('stacks the header card and the notes, and the buttons are as wide as the room', async ({ page, request }) => {
  await setNode(request, { id: 1, xrayVersion: '26.10.18' })
  await openNode(page, 1)
  const title = (await page.getByRole('heading', { level: 1, name: 'Node 1' }).boundingBox())!
  const check = (await page.getByRole('button', { name: 'Check for updates' }).boundingBox())!
  const remove = (await page.getByRole('button', { name: 'Remove', exact: true }).boundingBox())!
  // the actions are under the name, side by side
  expect(check.y).toBeGreaterThan(title.y + title.height)
  expect(Math.abs(remove.y - check.y)).toBeLessThanOrEqual(1)
  expect(remove.x + remove.width).toBeLessThanOrEqual(page.viewportSize()!.width)
  const note = (await attention(page).locator('> div').first().boundingBox())!
  const button = (await attention(page).getByRole('button', { name: 'Update Xray' }).boundingBox())!
  expect(button.y).toBeGreaterThan(note.y + note.height / 2)
  expect(button.width).toBeGreaterThan(note.width / 2)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})

test('keeps the dialogs of the node page inside the screen, with their buttons easy to hit', async ({ page }) => {
  await openNode(page, 1, 'settings')
  await page.getByRole('button', { name: 'Change Reality target…' }).click()
  const d = dialog(page, 'Change the Reality target')
  await settled(d)
  const box = (await d.boundingBox())!
  const view = page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(view.width)
  expect(box.width).toBeGreaterThan(view.width * 0.85)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(view.height)
  for (const c of [d.getByRole('textbox', { name: 'Reality target', exact: true }), d.getByRole('button', { name: 'Check', exact: true }), d.getByRole('button', { name: 'Cancel' }), d.getByRole('button', { name: 'Save and apply' }), d.getByRole('button', { name: 'Close', exact: true })]) {
    expect((await c.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  expect(await overflow(page)).toBeLessThanOrEqual(0)
  // the check's result, once it is there, fits the dialog too
  await d.getByRole('button', { name: 'Check', exact: true }).click()
  await expect(d.getByText('working', { exact: true })).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})

test('lists the router routes as two lines each instead of a table', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Routes', exact: true }).click()
  const routes = dialog(page, 'Router routes')
  await expect(routes.getByRole('table')).toHaveCount(0)
  const list = routes.getByRole('list', { name: 'Source addresses this plugin uses' })
  await expect(list.getByRole('listitem')).toHaveCount(3)
  const first = list.getByRole('listitem').first()
  await expect(first).toContainText('192.168.150.80')
  await expect(first).toContainText('Downloads · Foreign')
  await expect(first.getByText('ready')).toBeVisible()
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})

test('stacks the cards of the General tab in one column', async ({ page }) => {
  await openNode(page, 1, 'status')
  const boxes = await Promise.all(['Agent', 'Xray', 'Tunnel to this router'].map((t) => panel(page, t).boundingBox()))
  expect(new Set(boxes.map((b) => Math.round(b!.x))).size).toBe(1)
  for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.y).toBeGreaterThan(boxes[i - 1]!.y + boxes[i - 1]!.height - 1)
})

for (const lang of ['en', 'fa'] as const) {
  test(`names the two ends of the chart's timeline and nothing that could run into them, on the phone and a narrower one (${lang})`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem('remote-nodes.language', l), lang)
    const labels = { en: ['15 min ago', '10 min', '5 min', 'now'], fa: ['۱۵ دقیقه پیش', '۱۰ دقیقه', '۵ دقیقه', 'اکنون'] }[lang]
    for (const width of [412, 360]) {
      await page.setViewportSize({ width, height: 800 })
      await openNode(page, 1, 'status')
      const chart = page.getByRole('group', { name: lang === 'en' ? /^Download/ : /^دانلود/ })
      await expect(chart).toBeVisible()
      const shown: { x: number; w: number }[] = []
      for (const label of labels) {
        const el = chart.getByText(label, { exact: true })
        if (!(await el.isVisible())) continue
        const b = (await el.boundingBox())!
        shown.push({ x: b.x, w: b.width })
      }
      // the first and the last; the two in the middle are for wider screens
      expect(shown, `${width}px`).toHaveLength(2)
      shown.sort((a, b) => a.x - b.x)
      expect(shown[1].x, `${width}px`).toBeGreaterThan(shown[0].x + shown[0].w)
      // and the axis keeps to a line, inside the card
      const axis = (await chart.locator(':scope > div').first().locator('span').first().boundingBox())!
      expect(axis.height, `${width}px axis`).toBeLessThan(20)
      expect(axis.x, `${width}px axis`).toBeGreaterThanOrEqual(0)
      expect(await overflow(page)).toBeLessThanOrEqual(0)
    }
  })
}
