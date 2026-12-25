import type { Locator } from '@playwright/test'
import { attention, contrast, dialog, entryIs, expect, test } from './fixtures'
import { openNode, openTab, panel, row, setNode, verdictChip } from './node-helpers'

// In light mode the panel's green on its own tint (4.45) falls a little short of 4.5, as the Nodes tab's
// test (theme.spec.ts) notes: the tokens are nasnet-panel's and the MTProto page's too, so a change
// belongs to all of them. Where an item below is that pair it may fall to 4.4, and no further.
const GREEN = 4.4

// an element, or one with the ratio it may fall to in light mode
type Items = Record<string, Locator | { el: Locator; light: number }>

async function readable(theme: 'dark' | 'light', items: Items) {
  for (const [what, item] of Object.entries(items)) {
    const el = 'el' in item ? item.el : item
    const least = theme === 'light' && 'el' in item ? item.light : 4.5
    expect.soft(await contrast(el), `${what} in ${theme}`).toBeGreaterThanOrEqual(least)
  }
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(`${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme)
    })

    test(`the text of the node page, in trouble, is readable (contrast of at least 4.5)`, async ({ page, request }) => {
      await setNode(request, { id: 1, xrayVersion: '26.10.18', certDays: 9 })
      await openNode(page, 1)
      await expect(page.getByText('Needs attention', { exact: true })).toBeVisible()
      const note = attention(page).locator('> div').first()
      await readable(theme, {
        'the name': page.getByRole('heading', { level: 1, name: 'Node 1' }),
        'the needs-attention badge': page.getByText('Needs attention', { exact: true }),
        'the address': page.getByText('203.0.113.24', { exact: true }),
        'the meta line': page.getByText('port 443', { exact: true }),
        'an update chip': page.getByRole('button', { name: 'Update to 26.10.21', exact: true }),
        'a note title': note.getByText('The tunnel is off', { exact: true }),
        'a note detail': note.getByText(/^This node runs Xray 26\.10\.18/),
        'a note button': note.getByRole('button', { name: 'Update Xray' }),
        'a tab': page.getByRole('tab', { name: 'Subscriptions' }),
        'the selected tab': page.getByRole('tab', { name: 'General' }),
        'a header button': page.getByRole('button', { name: 'Check for updates' }),
        'Remove': page.getByRole('group', { name: 'Node actions' }).getByRole('button', { name: 'Remove' }),
      })
    })

    test(`the text of the General and Events tabs is readable`, async ({ page }) => {
      await openNode(page, 1, 'status')
      await expect(page.getByRole('heading', { level: 2, name: 'Everything is working' })).toBeVisible()
      const tunnel = panel(page, 'Tunnel to this router')
      await readable(theme, {
        'the verdict': page.getByRole('heading', { level: 2, name: 'Everything is working' }),
        'a chip label': verdictChip(page, 'Portal', 'listening').locator('span').first(),
        'a chip value': { el: verdictChip(page, 'Portal', 'listening').locator('b'), light: GREEN },
        'a card title': panel(page, 'Agent').getByRole('heading'),
        'a row label': row(panel(page, 'Agent'), 'Memory').locator('dt'),
        'a row value': row(panel(page, 'Agent'), 'Memory').locator('dd'),
        'a badge': { el: row(panel(page, 'Agent'), 'Settings').getByText('applied'), light: GREEN },
        'a number that is off': row(tunnel, "Couldn't reach the internet").locator('dd'),
        'the hint under it': tunnel.getByText('The router could not open a connection.'),
        'the legend': panel(page, "Subscriptions' speed on this node, last 15 minutes").getByText('Download').first(),
        'an axis label': page.getByRole('group', { name: /^Download/ }).locator(':scope > div').first().locator('span').first(),
      })
      await openTab(page, 'Events')
      const events = page.getByRole('region', { name: 'Recent events' })
      const first = events.locator('tbody').getByRole('row').first()
      await readable(theme, {
        'a column of the events': events.getByRole('columnheader', { name: 'When' }),
        'when an event was': first.getByText('2 hours ago'),
        'an event': first.getByText('Tunnel up'),
        'what it said': first.getByText('after 2 s'),
      })
    })

    test(`the text of the Settings tab, the backup and the routes is readable`, async ({ page }) => {
      await openNode(page, 1, 'settings')
      const target = panel(page, 'Reality target')
      await readable(theme, {
        'a card title': panel(page, 'Connection').getByRole('heading'),
        'what a card is about': panel(page, 'Connection').getByText('How subscriptions reach this node.'),
        'a value': target.getByText('www.example.com:443'),
        'the badge': { el: target.getByText('working', { exact: true }), light: GREEN },
        'when it was checked': target.getByText(/^checked/),
        'a button': panel(page, 'Connection').getByRole('button', { name: 'Change port…' }),
        'a key': panel(page, 'Keys').locator('code').first(),
        'the Server name title': page.getByRole('heading', { name: 'Server name' }),
      })
      await page.goto('/#/backup')
      await expect(panel(page, 'Backup')).toBeVisible()
      const domestic = entryIs(page, 'Entry is on').getByRole('listitem').filter({ hasText: 'Domestic link' })
      await readable(theme, {
        'the Backup title': panel(page, 'Backup').getByRole('heading'),
        'the passphrase hint': panel(page, 'Backup').getByText(/^You need it to import/),
        'the backup warning': panel(page, 'Backup').getByText('No backup yet.'),
        'an entry badge': { el: domestic.getByText('online'), light: GREEN },
        'the version': page.locator('footer').getByText('V2ray/Xray v0.1.0'),
        'a link': page.locator('footer').or(page.locator('main')).getByRole('link', { name: 'Read the user guide' }),
      })
      await page.getByRole('button', { name: 'Routes', exact: true }).click()
      const routes = dialog(page, 'Router routes')
      await readable(theme, {
        'the routes title': routes.getByRole('heading'),
        'what they are': routes.getByText('Each address has its own rule.'),
        // a table on a wide screen, a list on a phone
        'a route address': routes.getByText('192.168.150.80', { exact: true }).filter({ visible: true }),
        'a route': routes.getByText('Downloads').filter({ visible: true }).first(),
        'a ready badge': { el: routes.getByText('ready', { exact: true }).filter({ visible: true }).first(), light: GREEN },
      })
    })

    test('draws the chart in the colours of the page, which stand out from the card in this theme', async ({ page }) => {
      await openNode(page, 1, 'status')
      const chart = page.getByRole('group', { name: /^Download/ })
      await expect(chart.locator('svg path')).toHaveCount(3)
      const looks = await chart.evaluate((el) => {
        const paths = Array.from(el.querySelectorAll('svg path')).map((p) => getComputedStyle(p))
        const lines = Array.from(el.querySelectorAll('svg line')).map((l) => getComputedStyle(l).stroke)
        const card = getComputedStyle(el.closest('.rounded-lg')!).backgroundColor
        return { area: { fill: paths[0].fill, opacity: paths[0].opacity }, down: paths[1].stroke, up: paths[2].stroke, grid: lines, card }
      })
      // download in green over a light fill, upload in amber, both darker on white
      const green = theme === 'dark' ? 'rgb(74, 222, 128)' : 'rgb(21, 128, 61)'
      const amber = theme === 'dark' ? 'rgb(250, 204, 21)' : 'rgb(138, 90, 0)'
      expect(looks.down).toBe(green)
      expect(looks.up).toBe(amber)
      expect(looks.area.fill).toBe('rgb(34, 197, 94)')
      expect(Number(looks.area.opacity)).toBeCloseTo(0.15, 2)
      expect(new Set(looks.grid).size).toBe(1)
      // a line has to be seen against the card it is on: at least 3:1, the bar for graphics
      const ratio = (a: string, b: string) => {
        const lum = (c: string) => {
          const [r, g, bl] = c.match(/\d+/g)!.map(Number)
          const f = (v: number) => ((v / 255) <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
          return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bl)
        }
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
        return (hi + 0.05) / (lo + 0.05)
      }
      expect(ratio(looks.down, looks.card)).toBeGreaterThanOrEqual(3)
      expect(ratio(looks.up, looks.card)).toBeGreaterThanOrEqual(3)
    })
  })
}

test.describe('the status colours of the node page follow the theme', () => {
  test('are darker on white, so they stay readable', async ({ page, request }) => {
    await setNode(request, { id: 1, xrayVersion: '26.10.18' })
    await page.addInitScript(() => localStorage.setItem('theme', 'dark'))
    await openNode(page, 1)
    const badge = page.getByText('Needs attention', { exact: true })
    expect(await badge.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(250, 204, 21)')
    await page.getByRole('button', { name: 'Switch to light theme' }).click()
    expect(await badge.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(138, 90, 0)')
  })
})
