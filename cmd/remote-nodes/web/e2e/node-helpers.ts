import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { PAGE, dialog, expect } from './fixtures'

/** What mock-node.ts's POST /api/__node can put a node in; see its header. */
export interface NodeState {
  id: number
  xrayVersion?: string
  agentVersion?: string
  down?: boolean
  registered?: boolean
  crash?: boolean
  stopped?: boolean
  notApplied?: string
  certDays?: number
  hostKeyChanged?: boolean
  failNext?: string
  dialFailures?: number
  noSubscriptions?: boolean
  bridgeDown?: boolean
  unmeasured?: boolean
  legacy?: boolean
  unkept?: boolean
}

/** Puts one of the mock's nodes in a state, after the test's reset. */
export async function setNode(request: APIRequestContext, state: NodeState) {
  const res = await request.post('/api/__node', { headers: PAGE, data: state })
  expect(res.ok(), await res.text()).toBe(true)
}

type Tab = 'status' | 'subscriptions' | 'events' | 'settings'

/** Opens a node's page on a tab and waits for its header. */
export async function openNode(page: Page, id: number, tab: Tab = 'status', name: string | RegExp = `Node ${id}`) {
  await page.goto(`/#/nodes/${id}${tab === 'status' ? '' : `/${tab}`}`)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

/** The buttons that start something on a node: the pencil by its name, Remove in its header, the other two on its Settings tab. */
export const nodeButton = {
  rename: (page: Page) => page.getByRole('button', { name: /^(Rename node|تغییر نام نود)$/ }),
  remove: (page: Page) => page.getByRole('group', { name: /^(Node actions|اقدام‌های نود)$/ }).getByRole('button', { name: /^(Remove|حذف)$/ }),
  rotate: (page: Page) => page.getByRole('tabpanel').getByRole('button', { name: /^(Rotate keys|تعویض کلیدها)/ }),
  renew: (page: Page) => page.getByRole('tabpanel').getByRole('button', { name: /^(Renew now|تمدید اکنون)$/ }),
}

/** Opens a tab of the page that is open, in either language. */
export const openTab = (page: Page, tab: 'General' | 'Subscriptions' | 'Events' | 'Settings') =>
  page.getByRole('tab', { name: { General: /^(General|عمومی)$/, Subscriptions: /^(Subscriptions|اشتراک‌ها)$/, Events: /^(Events|رویدادها)$/, Settings: /^(Settings|تنظیمات)$/ }[tab] }).click()

/** Presses one of those buttons, from whichever tab is open. */
export async function start(page: Page, what: keyof typeof nodeButton) {
  if (what === 'rotate' || what === 'renew') await openTab(page, 'Settings')
  await nodeButton[what](page).click()
}

/** A card of the General tab or a setting of the Settings tab, found by its heading (all of it: a dialog's title may hold the same words). */
export const panel = (page: Page, title: string) =>
  page.getByRole('heading', { level: 2, name: title, exact: true }).locator('xpath=(ancestor::section | ancestor::div[contains(@class, "rounded-lg")])[last()]')

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** One row of a General card: its label (all of it, so "Connections" is not "Connections now") and what it says. */
export const row = (scope: Locator, label: string) => scope.locator('dt').filter({ hasText: new RegExp(`^${escape(label)}$`) }).locator('xpath=../..')

/** The four chips at the top of the General tab. */
export const verdictChip = (page: Page, label: string, value: string | RegExp) =>
  page.locator('main ul').first().getByRole('listitem').filter({ hasText: label }).filter({ hasText: value })

/** A confirmation, which is an alert dialog to screen readers. */
export const confirmDialog = (page: Page, name: string | RegExp) => page.getByRole('alertdialog', { name })

/** Closes a finished job's dialog. */
export async function finishJob(page: Page, done: string | RegExp) {
  const d = dialog(page, done)
  await expect(d).toBeVisible({ timeout: 20000 })
  await d.getByRole('button', { name: /^(Done|انجام شد)$/ }).click()
  await expect(d).toBeHidden()
}

/** The width the page overflows its window by, which is none when nothing scrolls sideways. */
export const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
