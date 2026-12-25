import type { Locator, Page } from '@playwright/test'
import { dialog, expect, popover, question, settled, test, toast, touchHeight } from './fixtures'
import { addButton, fillToLimit, flip, openNodeSubscriptions, openSubscriptions, row, statusDot } from './subs'

// These only mean something at phone width; the other specs run there too, as the same flows.
test.beforeEach(({ isMobile }) => {
  test.skip(!isMobile, 'phone width only')
})

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const height = async (el: Locator) => (await el.boundingBox())!.height
/** How far the page's own content (not the header) reaches past the right edge of the screen. */
const pastEdge = (page: Page) =>
  page.evaluate(() => {
    const edge = document.documentElement.clientWidth
    return Math.max(0, ...Array.from(document.querySelectorAll('main *')).map((el) => el.getBoundingClientRect().right - edge))
  })

const WORDS = {
  en: { add: 'Add subscription', addTitle: 'Add a subscription', share: 'Share', show: 'Show', replace: 'Replace this link…', edit: 'Edit Sara', remove: 'Delete subscription…' },
  fa: { add: 'افزودن اشتراک', addTitle: 'افزودن اشتراک', share: 'اشتراک‌گذاری', show: 'نمایش', replace: 'جایگزینی این لینک…', edit: 'ویرایش Sara', remove: 'حذف اشتراک…' },
}

for (const lang of ['en', 'fa'] as const) {
  test(`nothing scrolls sideways on either tab, with any dialog open (${lang})`, async ({ page }) => {
    const w = WORDS[lang]
    await page.addInitScript((l) => localStorage.setItem('remote-nodes.language', l), lang)
    for (const open of [() => openSubscriptions(page), () => openNodeSubscriptions(page, 1)]) {
      await open()
      expect(await overflow(page)).toBeLessThanOrEqual(0)

      // the add dialog, with a long name in it
      await page.getByRole('button', { name: w.add }).click()
      const add = dialog(page, w.addTitle)
      await add.locator('input[type="text"], input:not([type])').first().fill('A name that is much longer than the width of any phone could ever show on a single line')
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      await page.keyboard.press('Escape')

      // the share dialog, its link and its question
      await row(page, 'Sara').getByRole('button', { name: w.share, exact: true }).click()
      await expect(page.locator('[data-link]')).toBeVisible()
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      // the whole link, which is long
      await page.getByRole('button', { name: w.show, exact: true }).click()
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      await page.getByRole('button', { name: w.replace }).click()
      const replace = await question(page)
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      await page.keyboard.press('Escape')
      await expect(replace).toHaveCount(0)
      await page.getByRole('dialog').getByRole('button', { name: /^(Close|بستن)$/ }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)

      // the edit dialog, and the question its delete button asks
      await page.getByRole('button', { name: w.edit, exact: true }).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      await page.getByRole('button', { name: w.remove }).click()
      await question(page)
      expect(await overflow(page)).toBeLessThanOrEqual(0)
      await page.keyboard.press('Escape')
    }
  })
}

test('the controls are big enough to tap', async ({ page }) => {
  await openSubscriptions(page)
  const controls: [string, Locator][] = [
    ['Share', row(page, 'Sara').getByRole('button', { name: 'Share', exact: true })],
    ['Edit', row(page, 'Sara').getByRole('button', { name: 'Edit Sara', exact: true })],
    ['Add subscription', page.getByRole('button', { name: 'Add subscription' })],
  ]
  for (const [what, c] of controls) expect(await height(c), what).toBeGreaterThanOrEqual(44)

  await page.getByRole('button', { name: 'Add subscription' }).click()
  const add = dialog(page, 'Add a subscription')
  await settled(add)
  const box = (await add.boundingBox())!
  const view = page.viewportSize()!
  // nearly as wide as the screen, and all of it in sight
  expect(box.width).toBeGreaterThan(view.width * 0.85)
  expect(box.x + box.width).toBeLessThanOrEqual(view.width)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.y + box.height).toBeLessThanOrEqual(view.height)
  for (const [what, c] of [
    ['the name', add.getByLabel('Name')],
    ['a node to tick', add.locator('label').filter({ hasText: 'Node 1' })],
    ['a node that is down', add.locator('label').filter({ hasText: 'Node 2' })],
    ['Cancel', add.getByRole('button', { name: 'Cancel' })],
    ['the add button', addButton(add)],
    ['close', add.getByRole('button', { name: 'Close', exact: true })],
  ] as [string, Locator][])
    expect(await height(c), what).toBeGreaterThanOrEqual(44)
  await page.keyboard.press('Escape')

  await row(page, 'Sara').getByRole('button', { name: 'Share', exact: true }).click()
  const share = dialog(page, "Share Sara's link")
  await expect(share.locator('[data-link]')).toBeVisible()
  await settled(share)
  for (const [what, c] of [
    ['the tabs', share.getByRole('tablist', { name: 'Place' })],
    ['Show', share.getByRole('button', { name: 'Show', exact: true })],
    ['Copy link', share.getByRole('button', { name: 'Copy link' })],
    ['Save QR image', share.getByRole('button', { name: 'Save QR image' })],
    ['Copy all links', share.getByRole('button', { name: 'Copy all 2 links' })],
    ['Replace this link', share.getByRole('button', { name: 'Replace this link…' })],
  ] as [string, Locator][])
    expect(await height(c), what).toBeGreaterThanOrEqual(44)
  await page.keyboard.press('Escape')

  // the edit dialog holds what the row's menu did
  await row(page, 'Sara').getByRole('button', { name: 'Edit Sara', exact: true }).click()
  const edit = dialog(page, 'Edit Sara')
  await settled(edit)
  for (const [what, c] of [
    ['Reset usage', edit.getByRole('button', { name: 'Reset usage', exact: true })],
    ['No limit', edit.getByRole('button', { name: 'No limit', exact: true })],
    ['+10 GB', edit.getByRole('button', { name: '+10 GB' })],
    ['+30d', edit.getByRole('button', { name: '+30d' })],
    ['Ends on', edit.getByRole('button', { name: /^Ends on / })],
    ['Delete subscription', edit.getByRole('button', { name: 'Delete subscription…' })],
    ['Save', edit.getByRole('button', { name: 'Save' })],
  ] as [string, Locator][])
    expect(await height(c), what).toBeGreaterThanOrEqual(44)
  // a switch looks small, and takes a touch around it
  for (const node of ['Node 1', 'Node 2']) expect(await touchHeight(edit.getByRole('switch', { name: `Sara on ${node}` })), node).toBeGreaterThanOrEqual(44)
})

test("a node's tab has its controls big enough too", async ({ page }) => {
  await openNodeSubscriptions(page, 1)
  const controls: [string, Locator][] = [
    ['Share', row(page, 'Sara').getByRole('button', { name: 'Share', exact: true })],
    ['Edit', row(page, 'Sara').getByRole('button', { name: 'Edit Sara', exact: true })],
    ['Add subscription', page.getByRole('button', { name: 'Add subscription' })],
  ]
  for (const [what, c] of controls) expect(await height(c), what).toBeGreaterThanOrEqual(44)
})

test('cards stack in one column, the tiles two by two', async ({ page }) => {
  await openSubscriptions(page)
  const boxes = await Promise.all(['Ali', 'Dana', 'Kian'].map((n) => row(page, n).boundingBox()))
  expect(new Set(boxes.map((b) => Math.round(b!.x))).size).toBe(1)
  expect(boxes[1]!.y).toBeGreaterThan(boxes[0]!.y + boxes[0]!.height - 1)
  expect(boxes[2]!.y).toBeGreaterThan(boxes[1]!.y + boxes[1]!.height - 1)
  // the dot says how it is doing; a tap opens it
  await expect(statusDot(page, 'Sara')).toHaveAccessibleName('Online. on Node 1 · 3 connections')
  await statusDot(page, 'Sara').tap()
  await expect(popover(page)).toContainText('on Node 1 · 3 connections')
  await page.keyboard.press('Escape')
  // beside it one Share button and one Edit button to a card
  await expect(row(page, 'Sara').getByRole('button')).toHaveCount(3)
  const tiles = await page.locator('main .grid > div').all()
  expect(tiles).toHaveLength(4)
  const t = await Promise.all(tiles.map((x) => x.boundingBox()))
  expect(Math.round(t[0]!.y)).toBe(Math.round(t[1]!.y))
  expect(Math.round(t[2]!.y)).toBe(Math.round(t[3]!.y))
  expect(t[2]!.y).toBeGreaterThan(t[0]!.y + t[0]!.height - 1)
  // nothing in a tile is cut off: its text fits
  for (const x of tiles) expect(await x.evaluate((el) => Array.from(el.querySelectorAll('div')).every((d) => d.scrollWidth <= d.clientWidth + 1))).toBe(true)
})

test('the share dialog fits the screen, and everything in it can be reached', async ({ page }) => {
  await openSubscriptions(page)
  await row(page, 'Sara').getByRole('button', { name: 'Share', exact: true }).click()
  const d = dialog(page, "Share Sara's link")
  await expect(d.locator('[data-link]')).toBeVisible()
  await settled(d)
  const view = page.viewportSize()!
  const box = (await d.boundingBox())!
  expect(box.height).toBeLessThanOrEqual(view.height * 0.92 + 2)
  expect(box.y).toBeGreaterThanOrEqual(0)
  // the long link stays inside the dialog, on one line and shown whole
  for (const show of [false, true]) {
    if (show) await d.getByRole('button', { name: 'Show', exact: true }).click()
    const link = (await d.locator('[data-link]').boundingBox())!
    expect(link.x).toBeGreaterThanOrEqual(box.x)
    expect(link.x + link.width).toBeLessThanOrEqual(box.x + box.width)
  }
  // Replace is at the foot: scroll to it, and it is on the screen
  const replace = d.getByRole('button', { name: 'Replace this link…' })
  await replace.scrollIntoViewIfNeeded()
  const r = (await replace.boundingBox())!
  expect(r.y + r.height).toBeLessThanOrEqual(view.height)
  expect(r.x).toBeGreaterThanOrEqual(0)
  expect(r.x + r.width).toBeLessThanOrEqual(view.width)
})

test('a toast sits at the bottom, clear of the buttons of a dialog that opens with it', async ({ page }) => {
  await openSubscriptions(page)
  await flip(page, 'Kian', 'Node 1', true)
  const first = toast(page, 'Kian saved')
  await expect(first).toBeVisible()
  const view = page.viewportSize()!
  await settled(first)
  const b = (await first.boundingBox())!
  expect(b.y).toBeGreaterThan(view.height / 2)
  expect(b.y + b.height).toBeLessThanOrEqual(view.height)
  await expect(first).toHaveCount(0)

  await page.getByRole('button', { name: 'Add subscription' }).click()
  const add = dialog(page, 'Add a subscription')
  await add.getByLabel('Name').fill('Nika')
  await addButton(add).click()
  const note = toast(page, 'Nika added')
  await expect(note).toBeVisible()
  const share = dialog(page, "Share Nika's link")
  await expect(share.locator('[data-link]')).toBeVisible()
  await settled(share)
  await settled(note)
  const t = (await note.boundingBox())!
  for (const button of await share.getByRole('button').all()) {
    const c = (await button.boundingBox())!
    expect(c.y + c.height <= t.y || c.y >= t.y + t.height, (await button.innerText()) || 'Close').toBe(true)
  }
})

for (const width of [412, 360, 320]) {
  for (const lang of ['en', 'fa'] as const) {
    test(`at the limit the toolbar fits a ${width} px phone, in both tabs (${lang})`, async ({ page, request }) => {
      const w = WORDS[lang]
      await fillToLimit(request)
      await page.setViewportSize({ width, height: 800 })
      await page.addInitScript((l) => localStorage.setItem('remote-nodes.language', l), lang)
      for (const open of [() => openSubscriptions(page), () => openNodeSubscriptions(page, 1)]) {
        await open()
        const add = page.getByRole('button', { name: w.add })
        await expect(add).toHaveAttribute('aria-disabled', 'true')
        // (the header's buttons touch the edge of a 320 px screen, so this looks at what is under it)
        expect(await pastEdge(page), page.url()).toBeLessThanOrEqual(0)
        // everything in the toolbar is on the screen
        for (const c of [add, page.getByRole('searchbox')]) {
          const b = (await c.boundingBox())!
          expect(b.x).toBeGreaterThanOrEqual(0)
          expect(b.x + b.width).toBeLessThanOrEqual(width)
        }
        await add.tap({ force: true })
        await expect(popover(page)).toBeVisible()
        await settled(popover(page))
        const tip = (await popover(page).boundingBox())!
        expect(tip.x).toBeGreaterThanOrEqual(0)
        expect(tip.x + tip.width).toBeLessThanOrEqual(width)
      }
    })
  }
}

test('the popover that explains the limit opens by the button, on a tap', async ({ page, request }) => {
  await fillToLimit(request)
  await openSubscriptions(page)
  const button = page.getByRole('button', { name: 'Add subscription' })
  await button.tap({ force: true })
  const tip = popover(page)
  await expect(tip).toBeVisible()
  await settled(tip)
  const box = (await tip.boundingBox())!
  const view = page.viewportSize()!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(view.width)
  const b = (await button.boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(b.y + b.height)
  expect(box.width).toBeGreaterThan(view.width * 0.7)
  expect(await overflow(page)).toBeLessThanOrEqual(0)
})
