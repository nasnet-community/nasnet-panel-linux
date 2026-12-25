import type { Locator, Page } from '@playwright/test'
import { contrast, dialog, expect, popover, test, toast } from './fixtures'
import { addButton, flip, flipper, isTable, openNodeSubscriptions, openSubscriptions, pick, row, statusDot } from './subs'

const tile = (page: Page, label: string) => page.locator('main .grid > div').filter({ hasText: label })

async function check(page: Page, theme: 'dark' | 'light', texts: Record<string, Locator>) {
  for (const [what, el] of Object.entries(texts)) expect.soft(await contrast(el), `${what} in ${theme}`).toBeGreaterThanOrEqual(4.5)
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(`${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme)
    })

    test(`the text of the Subscriptions tab is readable (contrast of at least 4.5)`, async ({ page }) => {
      await openSubscriptions(page)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const sara = row(page, 'Sara')
      const mina = row(page, 'Mina')
      await check(page, theme, {
        'a name': sara.getByText('Sara', { exact: true }),
        'a limit': sara.getByText('62.0 GB of 100 GB'),
        'the days left': sara.getByText(/^41 days/),
        // a card leaves out what a table's columns have to say
        ...(isTable(page) && {
          'no limit': mina.getByText('No limit', { exact: true }),
          'no end date': mina.getByText('No end date', { exact: true }),
          'an end date': sara.getByText(/^\d{1,2} \w{3} 20\d\d$/),
          'a column': page.getByRole('columnheader', { name: 'Traffic', exact: true }).getByRole('button'),
        }),
        'a traffic line': mina.getByText('9.4 GB in 30 days'),
        'a share button': sara.getByRole('button', { name: 'Share', exact: true }),
        'a tile label': tile(page, 'Today').getByText('Today', { exact: true }),
        'a tile number': tile(page, 'Today').getByText('4.3 GB'),
        'a tile line': tile(page, 'Today').getByText(/^↑/),
        'the add button': page.getByRole('button', { name: 'Add subscription' }),
      })
      // what the dot before a name opens
      await statusDot(page, 'Sara').click()
      await check(page, theme, { 'a status': popover(page).getByText('Online', { exact: true }), 'its reason': popover(page).getByText('on Node 1 · 3 connections') })
      await page.keyboard.press('Escape')
      await pick(page, 'Sara', 'Edit')
      const places = dialog(page, 'Edit Sara').getByRole('group', { name: 'Switched on for' })
      await check(page, theme, {
        'the places': places.getByText('Switched on for'),
        'a place': places.getByText('Node 1', { exact: true }),
        'a node that is down': places.getByText('unreachable'),
        'a switch that waits': places.getByText('when it is back'),
      })
    })

    test(`the text of a node's tab is readable, an off row included`, async ({ page }) => {
      await openNodeSubscriptions(page, 1)
      const kian = row(page, 'Kian')
      await check(page, theme, {
        'a name': row(page, 'Sara').getByText('Sara', { exact: true }),
        'an off name': kian.getByText('Kian', { exact: true }),
        'an off traffic line': kian.getByText('5.2 GB in 30 days'),
      })
      await openNodeSubscriptions(page, 2)
      await check(page, theme, {
        'a tile that cannot say': tile(page, 'Online now').getByText('unknown while unreachable'),
      })
    })

    test('the text of the dialogs is readable', async ({ page }) => {
      await openSubscriptions(page)
      await page.getByRole('button', { name: 'Add subscription' }).click()
      const add = dialog(page, 'Add a subscription')
      await addButton(add).click()
      await expect(add).toContainText('Give the subscription a name.')
      await check(page, theme, {
        'the description': add.getByText(/places left/),
        'a label': add.getByText('Name', { exact: true }),
        'an error': add.getByText('Give the subscription a name.'),
        'a node that is down': add.getByText('unreachable'),
        'a node being installed': add.getByText('installing'),
        'a hint': add.getByText('Each node gives it its own link.'),
        'the dialog button': addButton(add),
      })
      await page.keyboard.press('Escape')

      await row(page, 'Sara').getByRole('button', { name: 'Share', exact: true }).click()
      const share = dialog(page, "Share Sara's links")
      await expect(share.locator('[data-link]')).toBeVisible()
      await check(page, theme, {
        'the title': share.getByRole('heading'),
        'the description': share.getByText('One link per place. Anyone with a link can use this subscription.'),
        'the chosen node': share.getByRole('tab', { name: 'Node 1', exact: true }),
        'the other node': share.getByRole('tab', { name: 'Node 2 unreachable' }),
        'the link': share.locator('[data-link]'),
        'the show button': share.getByRole('button', { name: 'Show', exact: true }),
        'the copy button': share.getByRole('button', { name: 'Copy link' }),
        'the image button': share.getByRole('button', { name: 'Save QR image' }),
        'the note on all links': share.getByText('One paste adds every link, so the app can use another place.'),
        'the button for all links': share.getByRole('button', { name: 'Copy all 2 links' }),
        'the note': share.getByText('Any app that opens vless:// links can use it.'),
        'the replace note': share.getByText('The old link stops working once it is replaced.'),
        'the replace button': share.getByRole('button', { name: 'Replace this link…' }),
      })
      await share.getByRole('button', { name: 'Replace this link…' }).click()
      const ask = page.getByRole('alertdialog', { name: "Replace Sara's link?" })
      await check(page, theme, {
        'a question': ask.getByText("The old link stops working. You'll share the new link with them."),
        'a question about a node': ask.getByText('This only changes the link for Node 1.'),
      })
    })

    test('the text of a toast is readable', async ({ page }) => {
      await openSubscriptions(page)
      await flip(page, 'Sara', 'Node 1', false)
      const note = toast(page, 'Sara saved')
      await expect(note).toBeVisible()
      await check(page, theme, { 'a toast': note.getByText('Sara saved') })
    })

    test('a switch looks on or off by more than its position: green and grey, in either theme', async ({ page }) => {
      await openSubscriptions(page)
      await pick(page, 'Ali', 'Edit')
      const track = async (node: string) => flipper(page, 'Ali', node).evaluate((el) => getComputedStyle(el).backgroundColor)
      const on = await track('Node 1')
      const off = await track('Node 2')
      expect(on).not.toBe(off)
      expect(on).toBe('rgb(34, 197, 94)')
    })
  })
}
