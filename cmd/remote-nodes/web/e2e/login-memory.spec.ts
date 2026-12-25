import type { Page } from '@playwright/test'
import { dialog, expect, fillAddNode, heapHolds, openAddNode, reset, test } from './fixtures'

// What the page's own heap holds, whatever holds it: the login is there while its dialog is open and its
// install can still fail, and nowhere once it is closed or the install worked. The check is the browser's
// own heap snapshot, which also sees a closure that a long-lived part of the page might have kept.

// no trace here: its recorder keeps a copy of every field's value on the element, which the snapshot would find
test.use({ trace: 'off' })

test.beforeEach(async ({ request }) => {
  await reset(request, { nodes: 2 })
})

const closeButton = (d: ReturnType<typeof dialog>) => d.getByRole('button', { name: 'Close', exact: true }).first()

async function send(page: Page, host: string, password: string, target?: string) {
  await openAddNode(page)
  const form = await fillAddNode(page, host, password)
  if (target) {
    await form.getByRole('button', { name: 'Advanced' }).click()
    await form.getByLabel('Reality target').fill(target)
  }
  await form.getByRole('button', { name: 'Connect and install' }).click()
}

// gone within a frame or two of the dialog going: the page flushes the last of what it queued then
const gone = (page: Page, text: string) => expect.poll(() => heapHolds(page, text), { timeout: 5000, intervals: [100, 250, 500] }).toBe(false)

test('is there while a failure can be fixed, and gone when the dialog closes', async ({ page }) => {
  const secret = 'heap-secret-closing-0001'
  await send(page, 'hasxray.example.com', secret)
  const d = dialog(page, "This server can't be used")
  await expect(d).toBeVisible({ timeout: 20000 })
  expect(await heapHolds(page, secret)).toBe(true)
  await closeButton(d).click()
  await expect(d).toBeHidden()
  await gone(page, secret)
})

test('is gone once the install it was sent for has worked', async ({ page }) => {
  const secret = 'heap-secret-success-0002'
  await send(page, 'portbusy.example.com', secret)
  const d = dialog(page, 'Installation failed')
  await expect(d).toBeVisible({ timeout: 20000 })
  expect(await heapHolds(page, secret)).toBe(true)
  await d.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(dialog(page, 'Node added')).toBeVisible({ timeout: 25000 })
  await gone(page, secret)
})

test('is gone when another dialog takes the place of the one that held it', async ({ page }) => {
  const secret = 'heap-secret-replaced-0003'
  await send(page, 'fail.example.com', secret)
  const d = dialog(page, 'Installation failed')
  await expect(d).toBeVisible({ timeout: 25000 })
  expect(await heapHolds(page, secret)).toBe(true)
  // Change details goes back to the form, with no login in it, and the dialog no longer holds the install
  await d.getByRole('button', { name: 'Change details' }).click()
  await expect(dialog(page, 'Add a node')).toBeVisible()
  await gone(page, secret)
})

test('is gone for an install that worked first time, the whole way through', async ({ page }) => {
  const secret = 'heap-secret-plain-0004'
  await send(page, '192.0.2.41', secret)
  await expect(dialog(page, 'Node added')).toBeVisible({ timeout: 25000 })
  await gone(page, secret)
  await closeButton(dialog(page, 'Node added')).click()
  await gone(page, secret)
})

test('is gone when the dialog closes on a Reality target that was refused', async ({ page }) => {
  const secret = 'heap-secret-target-0005'
  await send(page, 'plain.example.com', secret, 'www.fail.example.com')
  const d = dialog(page, 'Installation failed')
  await expect(d).toBeVisible({ timeout: 25000 })
  expect(await heapHolds(page, secret)).toBe(true)
  await closeButton(d).click()
  await expect(d).toBeHidden()
  await gone(page, secret)
})

test('is gone once another Reality target has worked', async ({ page }) => {
  const secret = 'heap-secret-target-0006'
  await send(page, 'plain.example.com', secret, 'www.fail.example.com')
  const d = dialog(page, 'Installation failed')
  await expect(d).toBeVisible({ timeout: 25000 })
  await d.getByRole('button', { name: 'Let the node choose one' }).click()
  await expect(dialog(page, 'Node added')).toBeVisible({ timeout: 25000 })
  await gone(page, secret)
})

test('is gone when the form is closed with a password typed in it and nothing sent', async ({ page }) => {
  const secret = 'heap-secret-unsent-0007'
  await openAddNode(page)
  const form = await fillAddNode(page, '192.0.2.41', secret)
  expect(await heapHolds(page, secret)).toBe(true)
  await form.getByRole('button', { name: 'Cancel' }).click()
  await expect(form).toHaveCount(0)
  await gone(page, secret)
})
