import { card, dialog, fillAddNode, leaks, liftLimit, nodeCards, toast, openAddNode, reset, test, stateHolds, expect } from './fixtures'

// the fifteen steps of an install, as the hub names them, with the Xray version the page adds
const STEPS = [
  'Check the server',
  'Download the agent',
  'Create the certificate',
  'Prepare the server',
  'Upload the agent',
  'Start the agent',
  'Check the agent',
  'Connect to the agent',
  'Download Xray 26.10.21',
  'Upload Xray 26.10.21',
  'Check Xray 26.10.21',
  'Choose a Reality target',
  'Create the keys',
  'Apply the configuration',
  'Save the node',
]

test.beforeEach(async ({ request }) => {
  // two nodes of the three, so there is room for one more
  await reset(request, { nodes: 2 })
})

test('adds a node: the form, then the install job with its steps, then the finished node', async ({ page }) => {
  await openAddNode(page)
  const form = dialog(page, 'Add a node')
  await expect(form).toContainText('The login is used once for the install and never stored.')
  // the name starts as the next free "Node N", and the port as 22 with the user root
  await expect(form.getByLabel('Name', { exact: true })).toHaveAttribute('placeholder', 'Node 3')
  await expect(form.getByLabel('SSH port')).toHaveValue('22')
  await expect(form.getByLabel('Username')).toHaveValue('root')
  await fillAddNode(page, '192.0.2.41')

  // the first host key is pinned as it is shown, with no question
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/nodes') && r.method() === 'POST')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  const body = (await sent).postDataJSON()
  expect(body).toMatchObject({ host: '192.0.2.41', name: 'Node 3', sshPort: 22, sshUser: 'root', password: 'a-password', entryPort: 443 })
  expect(body.hostKey).toMatch(/^SHA256:/)
  expect(body.privateKey).toBeUndefined()

  const job = dialog(page, 'Installing Node 3')
  await expect(job).toBeVisible()
  // every step is listed from the start, the later ones not started
  for (const step of STEPS) await expect(job.getByText(step)).toBeVisible()
  await expect(job).toContainText(/Step \d+ of 15 · \d+:\d\d so far/)
  // the upload reports how far it has got (a short window, so look often)
  await expect.poll(() => job.innerText(), { intervals: [40], timeout: 15000 }).toMatch(/\d+% · [\d.]+ of 18\.0 MB/)
  // the header has it too, and the list shows the node as installing (behind the dialog, so hidden from the accessibility tree)
  await expect(page.getByRole('button', { name: 'Installing Node 3', includeHidden: true })).toBeVisible()
  await expect(card(page, 'Node 3')).toContainText('Installing')

  const done = dialog(page, 'Node added')
  await expect(done).toBeVisible({ timeout: 20000 })
  await expect(done).toContainText(/Took \d+:\d\d/)
  await expect(done).toContainText('The agent is running and its tunnel is up.')
  for (const step of STEPS) await expect(done.getByText(step)).toBeVisible()
  await expect(done).toContainText('v1.3.0, managed profile')
  await expect(done).toContainText('www.example.com:443')
  await expect(toast(page, 'Node 3 added')).toBeVisible()
  // the list and the cap follow
  await expect(nodeCards(page)).toHaveCount(3)
  // behind the dialog, which hides the page from screen readers
  await expect(page.getByRole('button', { name: 'Add node', includeHidden: true })).toHaveAttribute('aria-disabled', 'true')
  await expect(card(page, 'Node 3')).toContainText('Working')

  await done.getByRole('button', { name: 'Open node' }).click()
  await expect(page).toHaveURL(/#\/nodes\/3$/)
  await expect(page.getByRole('heading', { name: 'Node 3' })).toBeVisible()
})

test('a name typed in is the name the node gets, and a key can stand in for the password', async ({ page }) => {
  await openAddNode(page)
  const form = dialog(page, 'Add a node')
  await form.getByLabel('Server address').fill('192.0.2.50')
  await form.getByLabel('Name', { exact: true }).fill('Tehran 1')
  await form.getByRole('radio', { name: 'Private key' }).click()
  await form.getByLabel('Private key').fill('-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----')
  await form.getByRole('button', { name: 'Advanced' }).click()
  await form.getByLabel('Entry port').fill('8443')
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/nodes') && r.method() === 'POST')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  const body = (await sent).postDataJSON()
  expect(body).toMatchObject({ host: '192.0.2.50', name: 'Tehran 1', entryPort: 8443 })
  expect(body.privateKey).toContain('BEGIN OPENSSH PRIVATE KEY')
  // only the chosen secret goes
  expect(body.password).toBeUndefined()
  await expect(dialog(page, 'Installing Tehran 1')).toBeVisible()
  await expect(dialog(page, 'Node added')).toBeVisible({ timeout: 20000 })
  await expect(card(page, 'Tehran 1')).toBeVisible()
})

test('closing the dialog does not stop the install: the tray shows it and a toast says when it is done', async ({ page }) => {
  await openAddNode(page)
  await fillAddNode(page, '192.0.2.41')
  await dialog(page, 'Add a node').getByRole('button', { name: 'Connect and install' }).click()
  const job = dialog(page, 'Installing Node 3')
  await expect(job).toBeVisible()
  // the close button says it keeps going
  await job.getByRole('button', { name: 'Close; it keeps going' }).first().click()
  await expect(job).toBeHidden()
  await expect(page.getByRole('button', { name: 'Installing Node 3' })).toBeVisible()
  await expect(toast(page, 'Node 3 added')).toBeVisible({ timeout: 20000 })
  await expect(card(page, 'Node 3')).toContainText('Working')
  await expect(page.getByRole('button', { name: 'Installing Node 3' })).toHaveCount(0)
  // the tray keeps the result for a while
  await page.getByRole('button', { name: 'Recent jobs' }).click()
  await expect(page.getByRole('region', { name: 'Jobs' })).toContainText('Node 3 added')
})

test('a changed host key stops the install until it is trusted on purpose', async ({ page }) => {
  await openAddNode(page)
  const form = await fillAddNode(page, 'changed.example.com')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  const stop = dialog(page, 'Add a node')
  await expect(stop).toContainText('changed.example.com shows a different key than last time.')
  await expect(stop).toContainText("If you didn't reinstall it, don't continue.")
  await expect(stop).toContainText('SHA256:u3Rq0Q1uV3Jc0mYw7b6o8xk3j2m9Pq5c1f0aZyXwVb8')
  const trust = stop.getByRole('button', { name: 'Trust and install' })
  await expect(trust).toBeDisabled()
  // Back keeps what was typed, the login included
  await stop.getByRole('button', { name: 'Back' }).click()
  await expect(stop.getByLabel('Server address')).toHaveValue('changed.example.com')
  await expect(stop.locator('input[type="password"]')).toHaveValue('a-password')
  await stop.getByRole('button', { name: 'Connect and install' }).click()
  await stop.getByLabel('I know why the key changed').check()
  await expect(trust).toBeEnabled()
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/nodes') && r.method() === 'POST')
  await trust.click()
  // the key it was shown is the key that is sent
  expect((await sent).postDataJSON().hostKey).toBe('SHA256:u3Rq0Q1uV3Jc0mYw7b6o8xk3j2m9Pq5c1f0aZyXwVb8')
  await expect(dialog(page, 'Node added')).toBeVisible({ timeout: 20000 })
})

test('an install that fails after changing the server cleans it up, keeps no node, and offers to try again or to change it', async ({ page }) => {
  await openAddNode(page)
  const form = await fillAddNode(page, 'fail.example.com')
  await form.getByLabel('Name', { exact: true }).fill('Frankfurt')
  await form.getByRole('button', { name: 'Advanced' }).click()
  await form.getByLabel('Entry port').fill('8443')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  const failed = dialog(page, 'Installation failed')
  await expect(failed).toBeVisible({ timeout: 20000 })
  await expect(failed).toContainText('Failed at step 7 of 17')
  await expect(failed.getByText("The agent doesn't answer on TCP port 9090 (dial tcp fail.example.com:9090: i/o timeout).")).toBeVisible()
  // the steps after it never started: one line, and the cleanup that came after them is shown
  await expect(failed.getByRole('button', { name: '8 steps not started' })).toBeVisible()
  await expect(failed.getByText('Upload Xray 26.10.21')).toHaveCount(0)
  await expect(failed.getByText('Clean up the server')).toBeVisible()
  await expect(failed.getByText('Discard the node')).toBeVisible()
  await expect(failed).toContainText('The server was cleaned up, and nothing was kept.')
  await expect(failed).toContainText('This router reaches the node over its Domestic link, so the address must be on the domestic list.')
  await expect(toast(page, 'Installation failed')).toBeVisible()
  // no node is left behind: the list and the cap are as they were
  await expect(failed.getByRole('button', { name: 'Open node' })).toHaveCount(0)
  await expect(nodeCards(page)).toHaveCount(2)
  await expect(card(page, 'Frankfurt')).toHaveCount(0)
  await expect(page.getByText("Installs that didn't finish")).toHaveCount(0)

  // Change details: the form as it was sent, the password typed again
  await failed.getByRole('button', { name: 'Change details' }).click()
  const again = dialog(page, 'Add a node')
  await expect(again.getByLabel('Server address')).toHaveValue('fail.example.com')
  await expect(again.getByLabel('Name', { exact: true })).toHaveValue('Frankfurt')
  await expect(again.getByLabel('SSH port')).toHaveValue('22')
  await expect(again.getByLabel('Username')).toHaveValue('root')
  await expect(again.locator('input[type="password"]')).toHaveValue('')
  await again.getByRole('button', { name: 'Advanced' }).click()
  await expect(again.getByLabel('Entry port')).toHaveValue('8443')
  expect(await stateHolds(page, 'a-password')).toBe(false)
})

test('an install that fails late fails there, cleans up, and has no hint about the domestic list', async ({ page }) => {
  await openAddNode(page)
  const form = await fillAddNode(page, 'late.example.com')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  const failed = dialog(page, 'Installation failed')
  await expect(failed).toBeVisible({ timeout: 20000 })
  await expect(failed).toContainText('Failed at step 12 of 17')
  await expect(failed).toContainText("www.example.com:443 didn't answer from this node")
  await expect(failed).toContainText('The server was cleaned up, and nothing was kept.')
  // the domestic hint belongs to the steps where the router reaches the node
  await expect(failed).not.toContainText('Domestic link')
  await expect(failed.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(nodeCards(page)).toHaveCount(2)
})

test('a job whose stream is refused is followed by polling', async ({ page }) => {
  await openAddNode(page)
  const form = await fillAddNode(page, 'poll.example.com')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  await expect(dialog(page, 'Installing Node 3')).toBeVisible()
  await expect(dialog(page, 'Node added')).toBeVisible({ timeout: 25000 })
  await expect(toast(page, 'Node 3 added')).toBeVisible()
})

test('holds the name to 64 characters, and shows the hub\'s sentence if a longer one gets through', async ({ page }) => {
  await openAddNode(page)
  const form = await fillAddNode(page, '192.0.2.41')
  const name = form.getByLabel('Name', { exact: true })
  await expect(name).toHaveAttribute('maxlength', '64')
  // typed, a longer name stops at the limit
  await name.pressSequentially('x'.repeat(70))
  expect(await name.inputValue()).toHaveLength(64)
  // one that got past the field is refused by the hub, in its own words
  await liftLimit(name)
  await name.fill('y'.repeat(65))
  await form.getByRole('button', { name: 'Connect and install' }).click()
  await expect(form.getByRole('alert')).toContainText('The name can have at most 64 characters.')
  // and 64 is fine
  await name.fill('z'.repeat(64))
  await form.getByRole('button', { name: 'Connect and install' }).click()
  await expect(dialog(page, `Installing ${'z'.repeat(64)}`)).toBeVisible()
})

test('says what is wrong with the form before asking the hub', async ({ page }) => {
  await openAddNode(page)
  const form = await fillAddNode(page, '192.0.2.41')
  await form.getByRole('button', { name: 'Advanced' }).click()
  await form.getByLabel('Entry port').fill('22')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  await expect(form.getByRole('alert')).toContainText('The entry port is a number from 1 to 65535, and not the SSH port.')
  await form.getByLabel('Entry port').fill('')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  await expect(form.getByRole('alert')).toContainText('The entry port is a number from 1 to 65535')
})

test('shows what the hub says when it cannot reach the node', async ({ page }) => {
  await openAddNode(page)
  const form = await fillAddNode(page, 'offline.example.com')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  // a code the page has its own words for
  await expect(form.getByRole('alert')).toContainText("The router can't reach this node. Check that it is on and its address is on the domestic list.")
  // still the form, with what was typed
  await expect(form.getByLabel('Server address')).toHaveValue('offline.example.com')
})

// The install a person sent is kept by the dialog that sent it, in memory, so that a fix can send it again:
// while the install runs, and while a failure can still be fixed. A good install lets go of it, so does
// closing the dialog, and it is in no storage, address or history whatever happens.
test('the login is held only while its dialog is open and its install can still fail', async ({ page }) => {
  const secret = 'hunter2-not-a-real-password'
  await openAddNode(page)
  const form = await fillAddNode(page, '192.0.2.41', secret)
  // typed, so the walk over the page's state does find it
  expect(await stateHolds(page, secret)).toBe(true)
  const field = await form.locator('input[type="password"]').elementHandle()
  await form.getByRole('button', { name: 'Connect and install' }).click()
  await expect(dialog(page, 'Installing Node 3')).toBeVisible()
  // the form's own field has nothing left in it, though the form is gone
  expect(await field!.evaluate((el: HTMLInputElement) => el.value)).toBe('')
  // kept while it runs, since it may fail, and nowhere a page can keep a thing
  expect(await stateHolds(page, secret)).toBe(true)
  expect(await leaks(page, secret)).toEqual([])
  // a good install has no use for it
  await expect(dialog(page, 'Node added')).toBeVisible({ timeout: 20000 })
  expect(await stateHolds(page, secret)).toBe(false)
  expect(await leaks(page, secret)).toEqual([])
})

test('closing the dialog lets go of the login, whatever became of the install', async ({ page }) => {
  const secret = 'hunter2-not-a-real-password'
  await openAddNode(page)
  const form = await fillAddNode(page, 'fail.example.com', secret)
  await form.getByRole('button', { name: 'Connect and install' }).click()
  const failed = dialog(page, 'Installation failed')
  await expect(failed).toBeVisible({ timeout: 20000 })
  // a failure that can be tried again keeps it, for that
  expect(await stateHolds(page, secret)).toBe(true)
  await failed.getByRole('button', { name: 'Close', exact: true }).first().click()
  await expect(failed).toBeHidden()
  expect(await stateHolds(page, secret)).toBe(false)
  expect(await leaks(page, secret)).toEqual([])
  // and one that was closed while it ran
  await page.getByRole('button', { name: 'Add node' }).click()
  const again = await fillAddNode(page, '192.0.2.41', secret)
  await again.getByRole('button', { name: 'Connect and install' }).click()
  const running = dialog(page, 'Installing Node 3')
  await expect(running).toBeVisible()
  await running.getByRole('button', { name: 'Close; it keeps going' }).first().click()
  await expect(running).toBeHidden()
  expect(await stateHolds(page, secret)).toBe(false)
  expect(await leaks(page, secret)).toEqual([])
  await expect(toast(page, 'Node 3 added')).toBeVisible({ timeout: 20000 })
  expect(await stateHolds(page, secret)).toBe(false)
})

test('the form has no take-over option, not even under Advanced, and never asks to take an Xray over', async ({ page }) => {
  await openAddNode(page)
  const form = await fillAddNode(page, 'hasxray.example.com')
  await form.getByRole('button', { name: 'Advanced' }).click()
  // what Advanced holds: the entry port and the Reality target, and nothing about taking over a server's Xray
  await expect(form.getByLabel('Entry port')).toBeVisible()
  await expect(form.getByLabel('Reality target')).toBeVisible()
  await expect(form.getByRole('checkbox')).toHaveCount(0)
  await expect(form.getByText(/take over|taking over/i)).toHaveCount(0)
  // so the request leaves the question out, and the server is refused
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/nodes') && r.method() === 'POST')
  await form.getByRole('button', { name: 'Connect and install' }).click()
  expect((await sent).postDataJSON().takeOverXray).toBeUndefined()
  const refused = dialog(page, "This server can't be used")
  await expect(refused).toBeVisible({ timeout: 20000 })
  // the refusal's own dialog is where taking it over is offered, with its warning
  await expect(refused.getByRole('button', { name: 'Take over and continue' })).toBeVisible()
  await expect(refused).toContainText('Taking it over stops that Xray')
  // Change details: the form again, with no option in it
  await refused.getByRole('button', { name: 'Change details' }).click()
  const again = dialog(page, 'Add a node')
  await expect(again.getByLabel('Server address')).toHaveValue('hasxray.example.com')
  await again.getByRole('button', { name: 'Advanced' }).click()
  await expect(again.getByRole('checkbox')).toHaveCount(0)
  await expect(again.getByText(/take over|taking over/i)).toHaveCount(0)
})

test.describe('the Reality target', () => {
  const post = (page: import('@playwright/test').Page) => page.waitForRequest((r) => r.url().endsWith('/api/nodes') && r.method() === 'POST')

  test('is optional, under Advanced, and left out of the request when it is empty', async ({ page }) => {
    await openAddNode(page)
    const form = await fillAddNode(page, '192.0.2.41')
    // closed with Advanced
    await expect(form.getByLabel('Reality target')).toHaveCount(0)
    await form.getByRole('button', { name: 'Advanced' }).click()
    const field = form.getByLabel('Reality target')
    await expect(field).toHaveValue('')
    await expect(field).toHaveAttribute('placeholder', 'www.example.com:443')
    await expect(form).toContainText('Optional. Left empty, the node looks for a site in its own network, then elsewhere in Iran.')
    const sent = post(page)
    await form.getByRole('button', { name: 'Connect and install' }).click()
    const body = (await sent).postDataJSON()
    expect(body).toMatchObject({ host: '192.0.2.41', entryPort: 443 })
    expect('handshakeTarget' in body).toBe(false)
    // a blank one is none
    await expect(dialog(page, 'Node added')).toBeVisible({ timeout: 25000 })
  })

  test('is sent as the hub takes one, and the node that is added has it', async ({ page }) => {
    await openAddNode(page)
    const form = await fillAddNode(page, '192.0.2.41')
    await form.getByRole('button', { name: 'Advanced' }).click()
    // typed as the settings dialog takes it: a scheme and a path go, the host is lower case, the port is 443 when left out
    await form.getByLabel('Reality target').fill(' https://WWW.Debian.org/index.html ')
    const sent = post(page)
    await form.getByRole('button', { name: 'Connect and install' }).click()
    expect((await sent).postDataJSON().handshakeTarget).toBe('www.debian.org:443')
    // the step that checks it names it, and the finished install says it
    const job = dialog(page, /Installing Node 3|Node added/)
    await expect(job).toBeVisible()
    const done = dialog(page, 'Node added')
    await expect(done).toBeVisible({ timeout: 25000 })
    await expect(done).toContainText('www.debian.org:443')
    await expect(done).not.toContainText('www.example.com:443')
    // the node's Settings tab shows it
    await done.getByRole('button', { name: 'Open node' }).click()
    await page.getByRole('tab', { name: 'Settings' }).click()
    await expect(page.getByRole('heading', { name: 'Reality target' })).toBeVisible()
    await expect(page.locator('b').filter({ hasText: /^www\.debian\.org:443$/ })).toBeVisible()
  })

  test('keeps the port that is typed', async ({ page }) => {
    await openAddNode(page)
    const form = await fillAddNode(page, '192.0.2.41')
    await form.getByRole('button', { name: 'Advanced' }).click()
    await form.getByLabel('Reality target').fill('www.debian.org:8443')
    const sent = post(page)
    await form.getByRole('button', { name: 'Connect and install' }).click()
    expect((await sent).postDataJSON().handshakeTarget).toBe('www.debian.org:8443')
    await expect(dialog(page, 'Node added')).toBeVisible({ timeout: 25000 })
  })

  test('that is not a site stops the install and says so below the form, with Advanced open or closed', async ({ page }) => {
    await openAddNode(page)
    const form = await fillAddNode(page, '192.0.2.41')
    let posted = false
    page.on('request', (r) => r.url().endsWith('/api/nodes') && r.method() === 'POST' && (posted = true))
    await form.getByRole('button', { name: 'Advanced' }).click()
    const field = form.getByLabel('Reality target')
    await field.fill('not a site')
    await form.getByRole('button', { name: 'Connect and install' }).click()
    await expect(form.getByRole('alert')).toHaveText('Give a site as host:port, such as www.example.com:443.')
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    // an address is no site either: the name in the hello has to be a host name
    await field.fill('203.0.113.5:443')
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    // with Advanced closed the field is out of sight, so the words come below the form all the same
    await form.getByRole('button', { name: 'Advanced' }).click()
    await form.getByRole('button', { name: 'Connect and install' }).click()
    await expect(form.getByRole('alert')).toHaveText('Give a site as host:port, such as www.example.com:443.')
    expect(posted).toBe(false)
    // and what was typed is still there when it is opened again
    await form.getByRole('button', { name: 'Advanced' }).click()
    await expect(form.getByLabel('Reality target')).toHaveValue('203.0.113.5:443')
    // a good one clears it
    await form.getByLabel('Reality target').fill('www.debian.org')
    await expect(form.getByLabel('Reality target')).not.toHaveAttribute('aria-invalid', 'true')
  })

  test('is refused by the hub before anything starts when it still gets past the field', async ({ page }) => {
    // a request made by hand, as a page of another build might make it
    const send = (handshakeTarget: unknown) =>
      page.request.post('/api/nodes', {
        headers: { 'X-RemoteNodes-UI': '1' },
        data: { host: '192.0.2.50', name: 'By hand', sshPort: 22, sshUser: 'root', password: 'x', hostKey: 'SHA256:abc', handshakeTarget },
      })
    for (const [bad, says] of [
      ['https://www.example.com/x', 'The Reality target must look like www.example.com:443.'],
      ['www.example.com:70000', 'The Reality target has no valid port.'],
      ['203.0.113.5:443', 'The Reality target has to be a host name, not an address.'],
    ] as const) {
      const res = await send(bad)
      expect(res.status(), bad).toBe(400)
      expect((await res.json()).error, bad).toBe(says)
    }
    // no node was made of any of them
    const nodes = await page.request.get('/api/nodes', { headers: { 'X-RemoteNodes-UI': '1' } })
    expect((await nodes.json()).some((n: { host: string }) => n.host === '192.0.2.50')).toBe(false)
  })

  test('is filled in again by Try again, with the rest of the form', async ({ page }) => {
    await openAddNode(page)
    const form = await fillAddNode(page, 'fail.example.com')
    await form.getByRole('button', { name: 'Advanced' }).click()
    await form.getByLabel('Reality target').fill('www.debian.org:8443')
    await form.getByRole('button', { name: 'Connect and install' }).click()
    const failed = dialog(page, 'Installation failed')
    await expect(failed).toBeVisible({ timeout: 25000 })
    await failed.getByRole('button', { name: 'Close', exact: true }).first().click()
    // the tray, where no login is held, offers the same install again
    await page.getByRole('button', { name: 'Recent jobs' }).click()
    await page.getByRole('region', { name: 'Jobs' }).getByRole('button', { name: 'Try again' }).first().click()
    const again = dialog(page, 'Add a node')
    await expect(again.getByLabel('Server address')).toHaveValue('fail.example.com')
    await again.getByRole('button', { name: 'Advanced' }).click()
    await expect(again.getByLabel('Reality target')).toHaveValue('www.debian.org:8443')
  })
})
