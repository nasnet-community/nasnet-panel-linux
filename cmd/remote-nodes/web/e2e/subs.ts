import type { APIRequestContext, Locator, Page } from '@playwright/test'
import qrcode from 'qrcode-generator'
import { PAGE, expect } from './fixtures'

// the page switches from cards to a table at Tailwind's lg width
const TABLE_FROM = 1024

/** Whether the lists show as a table: wide screens do, phones get cards. */
export const isTable = (page: Page) => page.viewportSize()!.width >= TABLE_FROM

/** Opens the root Subscriptions tab once its list has loaded. */
export async function openSubscriptions(page: Page) {
  await page.goto('/#/subscriptions')
  await expect(page.getByRole('button', { name: /^(Edit|ویرایش) Sara$/ })).toBeVisible()
}

/** Opens a node's Subscriptions tab once its list has loaded. */
export async function openNodeSubscriptions(page: Page, id: number) {
  await page.goto(`/#/nodes/${id}/subscriptions`)
  await expect(page.getByRole('button', { name: /^(Edit|ویرایش) Sara$/ })).toBeVisible()
}

/** One subscription's row in a table (its first cell holds the name and how it is doing), or its card on a phone. */
export const row = (page: Page, name: string): Locator =>
  isTable(page)
    ? page.getByRole('row').filter({ has: page.getByRole('cell').first().getByText(name, { exact: true }) })
    : page.locator('main ul > li').filter({ has: page.getByText(name, { exact: true }) })

/** The dot before a subscription's name; its words (Online, where, how many connections) are its name to screen readers and open from it. */
export const statusDot = (page: Page, name: string) => row(page, name).locator('[data-status]').getByRole('button')

/** The switch of a subscription on a node, in its Edit dialog. */
export const flipper = (page: Page, name: string, node: string, on = 'on') => page.getByRole('switch', { name: `${name} ${on} ${node}`, exact: true })

/**
 * Opens the Edit dialog and checks whether the subscription is on for a node. The dialog shows what the list held when
 * it opened, and right after a save the list may still be loading, so it is opened again until the two agree.
 */
export async function openEditWith(page: Page, name: string, node: string, on: boolean) {
  await expect(async () => {
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: `Edit ${name}` })).toHaveCount(0)
    await pick(page, name, 'Edit')
    await expect(flipper(page, name, node)).toHaveAttribute('aria-checked', String(on), { timeout: 300 })
  }).toPass({ timeout: 10000 })
}

/** Switches a subscription on or off on a node, the way the page does it: in the Edit dialog, with Save. */
export async function flip(page: Page, name: string, node: string, to: boolean) {
  await openEditWith(page, name, node, !to)
  await flipper(page, name, node).click()
  await page.getByRole('dialog', { name: `Edit ${name}` }).getByRole('button', { name: 'Save', exact: true }).click()
}

/** The names of the subscriptions in the order they are listed, read from their Edit buttons. */
export const listed = (page: Page) =>
  page.getByRole('button', { name: /^(Edit|ویرایش) \S/ }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')!.replace(/^\S+ /, '')))

/**
 * Starts one of a subscription's actions. Share and Edit are buttons of its row; resetting its usage and
 * deleting it are in the Edit dialog. A reset waits there for Save, so this saves it; a delete asks first,
 * and this leaves the question open. `lang`: the page is in Persian.
 */
export async function pick(page: Page, name: string, item: 'Edit' | 'Share link' | 'Reset usage' | 'Delete subscription', lang: 'en' | 'fa' = 'en') {
  if (item === 'Share link') return row(page, name).getByRole('button', { name: lang === 'fa' ? 'اشتراک‌گذاری' : 'Share', exact: true }).click()
  const edit = lang === 'fa' ? `ویرایش ${name}` : `Edit ${name}`
  await page.getByRole('button', { name: edit, exact: true }).click()
  if (item === 'Edit') return
  const d = page.getByRole('dialog', { name: edit })
  if (item === 'Reset usage') {
    await d.getByRole('button', { name: lang === 'fa' ? 'صفر کردن مصرف' : 'Reset usage', exact: true }).click()
    return d.getByRole('button', { name: lang === 'fa' ? 'ذخیره' : 'Save', exact: true }).click()
  }
  await d.getByRole('button', { name: lang === 'fa' ? 'حذف اشتراک…' : 'Delete subscription…' }).click()
}

/** The button that adds, in the Add dialog: "Add and share" while a place is ticked, since its link is ready at once. */
export const addButton = (d: Locator) => d.getByRole('button', { name: /^(Add and share|Add subscription|افزودن و اشتراک‌گذاری|افزودن اشتراک)$/ })

/** The tabs of the Share dialog, one per place the subscription has a link on. */
export const placeTabs = (d: Locator) => d.getByRole('tablist', { name: /^(Place|جا)$/ }).getByRole('tab')

/** The link in the share dialog, as text. */
export const linkText = (page: Page) => page.locator('[data-link]').innerText()

/** Adds a subscription without the page, as another browser tab (or a script) would. */
export const addViaApi = (request: APIRequestContext, name: string, nodeIds: number[] = [1]) =>
  request.post('/api/subscriptions', { headers: PAGE, data: { name, nodeIds } })

/** Puts the router at its limit of subscriptions, 10 in all, with nothing on the page yet. */
export async function fillToLimit(request: APIRequestContext, to = 10) {
  const have = (await (await request.get('/api/subscriptions', { headers: PAGE })).json()).length
  for (let n = have; n < to; n += 1) expect((await addViaApi(request, `Extra ${n + 1}`)).ok()).toBe(true)
}

/**
 * The path a QR code of `text` draws, as the page's QrCode component makes it (same library and
 * settings). Comparing it with the page's own tells what text the page's code holds.
 */
export function qrPath(text: string): string {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  return /<path d="([^"]*)"/.exec(qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true }))![1]
}

/** The path of the QR code the share dialog shows. */
export const shownQrPath = (page: Page) => page.locator('[role="img"] svg path').first().getAttribute('d')
