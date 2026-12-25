import { card, dialog, nodeCards, toast, reset, test, stateHolds, expect } from './fixtures'
import { panel } from './node-helpers'

const PASS = 'correct horse battery staple'

/** Exports a backup from the page as it is, and returns the file the browser got. */
async function exportBackup(page: import('@playwright/test').Page, passphrase = PASS) {
  await page.goto('/#/backup')
  await page.getByLabel('Passphrase').fill(passphrase)
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export backup' }).click()
  const file = await download
  return { name: file.suggestedFilename(), data: Buffer.concat(await collect(await file.createReadStream())) }
}

async function collect(stream: NodeJS.ReadableStream | null): Promise<Buffer[]> {
  const chunks: Buffer[] = []
  if (stream) for await (const c of stream as AsyncIterable<Buffer>) chunks.push(c)
  return chunks
}

test.describe('the Routes button on top of the page', () => {
  /** The rows of the open dialog: a table on a wide screen, a list on a phone. */
  const routeRows = (page: import('@playwright/test').Page, isMobile: boolean) => {
    const d = dialog(page, 'Router routes')
    return isMobile ? d.getByRole('list', { name: 'Source addresses this plugin uses' }).getByRole('listitem') : d.getByRole('table', { name: 'Source addresses this plugin uses' }).locator('tbody tr')
  }

  test('says what the router\'s three addresses are for, and whether each has its route', async ({ page, isMobile }) => {
    await page.goto('/')
    // nothing is missing, so the button has no badge
    await page.getByRole('button', { name: 'Routes', exact: true }).click()
    const d = dialog(page, 'Router routes')
    await expect(d).toContainText('Each address has its own rule. If a route is missing, that traffic is dropped.')
    const rows = routeRows(page, isMobile)
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('192.168.150.80')
    await expect(rows.nth(0)).toContainText('Downloads')
    await expect(rows.nth(0)).toContainText('Foreign')
    await expect(rows.nth(1)).toContainText('192.168.150.160')
    await expect(rows.nth(1)).toContainText('Entry exit')
    await expect(rows.nth(1)).toContainText('VPN')
    await expect(rows.nth(2)).toContainText('192.168.150.1')
    await expect(rows.nth(2)).toContainText('Nodes and tunnel')
    await expect(rows.nth(2)).toContainText('Domestic')
    // whether a route is there is what matters most, so it is in sight on a phone as well
    for (let i = 0; i < 3; i++) await expect(rows.nth(i).getByText('ready', { exact: true })).toBeInViewport({ ratio: 1 })
    if (!isMobile) {
      // a table with its columns named, for those who read it by column
      for (const h of ['Address', 'Used for', 'Route', 'Status']) await expect(d.getByRole('columnheader', { name: h })).toBeVisible()
    }
    await d.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(d).toHaveCount(0)
  })

  test('counts the routes that are missing before it is opened', async ({ page, request, isMobile }) => {
    await reset(request, { fresh: true })
    await page.goto('/')
    await page.getByRole('button', { name: /^Routes\s*2 missing$/ }).click()
    // the address with no route says so; the one for downloads does not need one of these
    const rows = routeRows(page, isMobile)
    await expect(rows.getByText('missing', { exact: true })).toHaveCount(2)
    await expect(rows.getByText('ready', { exact: true })).toHaveCount(1)
  })
})

test('the footer gives the version and the commit on every tab', async ({ page }) => {
  for (const path of ['/', '/#/backup', '/#/nodes/1']) {
    await page.goto(path)
    await expect(page.locator('footer')).toHaveText(/^V2ray\/Xray v0\.1\.0\s*a1b2c3d$/)
  }
})

test.describe('the backup', () => {
  test('warns until the first one, and asks for a passphrase', async ({ page }) => {
    await page.goto('/#/backup')
    const backup = panel(page, 'Backup')
    await expect(backup).toContainText('The backup holds the certificate authority every node trusts. Keep it safe.')
    await expect(backup).toContainText("No backup yet. If this router's data is lost, every node has to be installed again.")
    await expect(backup).toContainText("You need it to import the backup. It can't be recovered.")
    await expect(page.getByLabel('Passphrase')).toHaveAttribute('type', 'password')
    // no passphrase, no file
    let asked = false
    page.on('request', (r) => r.url().endsWith('/api/backup/export') && (asked = true))
    await backup.getByRole('button', { name: 'Export backup' }).click()
    await expect(backup.getByText('Enter a passphrase.')).toBeVisible()
    expect(asked).toBe(false)
  })

  test('exports a file under the name the hub gives, and then it is no longer "no backup yet"', async ({ page }) => {
    await page.goto('/#/backup')
    await page.getByLabel('Passphrase').fill(PASS)
    const sent = page.waitForRequest((r) => r.url().endsWith('/api/backup/export') && r.method() === 'POST')
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export backup' }).click()
    const file = await download
    expect((await sent).postDataJSON()).toEqual({ passphrase: PASS })
    expect(file.suggestedFilename()).toMatch(/^remote-nodes-backup-\d{4}-\d\d-\d\d\.rnbackup$/)
    const text = Buffer.concat(await collect(await file.createReadStream())).toString()
    expect(text.startsWith('RNBK1\n')).toBe(true)
    await expect(toast(page, `Backup saved as ${file.suggestedFilename()}`)).toBeVisible()
    // the passphrase has done its work and is gone
    await expect(page.getByLabel('Passphrase')).toHaveValue('')
    expect(await stateHolds(page, PASS)).toBe(false)
    const backup = panel(page, 'Backup')
    await expect(backup).toContainText(/Last backup (just now|\d+ minutes? ago)\./)
    await expect(backup.getByText('No backup yet.')).toHaveCount(0)
    // the hub keeps the date, so a reload still knows
    await page.reload()
    await expect(panel(page, 'Backup')).toContainText(/Last backup (just now|\d+ minutes? ago)\./)
  })

  test('says what went wrong when the hub can not make the file', async ({ page }) => {
    await page.route('**/api/backup/export', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal', error: 'disk is full' }) }))
    await page.goto('/#/backup')
    await page.getByLabel('Passphrase').fill(PASS)
    await page.getByRole('button', { name: 'Export backup' }).click()
    await expect(panel(page, 'Backup').getByText('disk is full')).toBeVisible()
    // nothing was saved, so it is still no backup, and the passphrase stays to try again
    await expect(panel(page, 'Backup')).toContainText('No backup yet.')
    await expect(page.getByLabel('Passphrase')).toHaveValue(PASS)
  })
})

test.describe('importing a backup', () => {
  test('is not for an install that has nodes, and says so', async ({ page }) => {
    await page.goto('/#/backup')
    await page.getByRole('button', { name: 'Import…' }).click()
    const d = dialog(page, 'Import a backup')
    await expect(d).toContainText('The nodes come back and reconnect on their own, with no SSH login.')
    await expect(d.getByText('This install already has nodes. A backup can only be imported on an empty one.')).toBeVisible()
    await expect(d.getByRole('button', { name: 'Import backup' })).toBeDisabled()
    await expect(d.getByLabel('Backup file')).toBeDisabled()
    await d.getByRole('button', { name: 'Cancel' }).click()
    await expect(d).toBeHidden()
  })

  test('brings the nodes back on a fresh install, and tells a wrong passphrase from a wrong file', async ({ page, request }) => {
    const backup = await exportBackup(page)
    expect(backup.data.length).toBeGreaterThan(100)

    await reset(request, { fresh: true })
    await page.goto('/#/backup')
    await page.reload()
    await page.getByRole('button', { name: 'Import…' }).click()
    const d = dialog(page, 'Import a backup')
    const go = d.getByRole('button', { name: 'Import backup' })
    await expect(d.getByText('This install already has nodes.')).toHaveCount(0)

    // nothing chosen, nothing sent
    let sent = 0
    page.on('request', (r) => r.url().endsWith('/api/backup/import') && sent++)
    await go.click()
    await expect(d.getByRole('alert')).toContainText('Choose the backup file.')
    await d.getByLabel('Backup file').setInputFiles({ name: backup.name, mimeType: 'application/octet-stream', buffer: backup.data })
    await go.click()
    await expect(d.getByRole('alert')).toContainText('Enter a passphrase.')
    expect(sent).toBe(0)

    // a passphrase that does not open it
    await d.getByLabel('Passphrase').fill('not the passphrase')
    await go.click()
    await expect(d.getByRole('alert')).toContainText("That passphrase doesn't open this backup.")
    expect(sent).toBe(1)

    // a file that is not a backup at all
    await d.getByLabel('Backup file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('shopping list') })
    await go.click()
    await expect(d.getByRole('alert')).toContainText("This file isn't a V2ray/Xray backup.")

    // a file too big to be one is turned away without being sent
    await d.getByLabel('Backup file').setInputFiles({ name: 'movie.bak', mimeType: 'application/octet-stream', buffer: Buffer.alloc(3 * 1024 * 1024) })
    const before = sent
    await go.click()
    await expect(d.getByRole('alert')).toContainText("This file isn't a V2ray/Xray backup.")
    expect(sent).toBe(before)

    // the right file with the right passphrase
    await d.getByLabel('Backup file').setInputFiles({ name: backup.name, mimeType: 'application/octet-stream', buffer: backup.data })
    await d.getByLabel('Passphrase').fill(PASS)
    const body = page.waitForRequest((r) => r.url().endsWith('/api/backup/import') && r.method() === 'POST')
    await go.click()
    const posted = (await body).postDataJSON()
    expect(posted.passphrase).toBe(PASS)
    expect(Buffer.from(posted.data, 'base64').toString().startsWith('RNBK1\n')).toBe(true)
    const done = dialog(page, 'Imported 3 nodes')
    await expect(done).toBeVisible()
    await expect(done).toContainText('They reconnect on their own. Open the Nodes tab to see them.')
    await expect(toast(page, 'Imported 3 nodes')).toBeVisible()
    // neither the passphrase nor the file is kept
    expect(await stateHolds(page, PASS)).toBe(false)
    await done.getByRole('button', { name: 'Show nodes' }).click()
    await expect(page).toHaveURL(/#\/$/)
    for (const name of ['Node 1', 'Node 2']) await expect(card(page, name)).toBeVisible()
    // Node 3 was being installed when the backup was made: no job brings it back, so it is an unfinished install
    await expect(page.getByRole('region', { name: "Installs that didn't finish" })).toContainText('Node 3')
    await expect(nodeCards(page)).toHaveCount(2)
    // and they came back working, since they trust this router already
    await expect(card(page, 'Node 1')).toContainText('Working')
  })

  test('says the install is not empty when the hub says so, in the hub\'s words', async ({ page }) => {
    const backup = await exportBackup(page)
    await page.route('**/api/backup/import', (route) =>
      route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'bad_request', error: 'a backup can only be imported on an empty install, with no nodes' }) }),
    )
    // a page that thinks it is empty: the config says no nodes
    await page.route('**/api/config', async (route) => {
      const res = await route.fetch()
      const json = await res.json()
      await route.fulfill({ response: res, json: { ...json, nodeCount: 0 } })
    })
    await page.reload()
    await page.getByRole('button', { name: 'Import…' }).click()
    const d = dialog(page, 'Import a backup')
    await d.getByLabel('Backup file').setInputFiles({ name: backup.name, mimeType: 'application/octet-stream', buffer: backup.data })
    await d.getByLabel('Passphrase').fill(PASS)
    await d.getByRole('button', { name: 'Import backup' }).click()
    await expect(d.getByRole('alert')).toContainText('a backup can only be imported on an empty install, with no nodes')
  })
})
