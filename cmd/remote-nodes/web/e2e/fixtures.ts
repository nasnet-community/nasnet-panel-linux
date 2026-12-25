import { test as base, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'

/** Every test starts from the mock's sample data and fails on page errors. */
export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page, request }, use) => {
      await reset(request)
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => m.type() === 'error' && !isExpectedHttpError(m.text()) && errors.push(m.text()))
      await use(errors)
      expect(errors, 'the page logged errors').toEqual([])
    },
    { auto: true },
  ],
})

// The browser logs failed requests (a refused login's 400, a node at its limit's 409, a job
// stream that answers 503) as console errors; the page handles those, so they are not failures.
function isExpectedHttpError(text: string) {
  return (
    /Failed to load resource: the server responded with a status of (4|5)\d\d/.test(text) ||
    /EventSource's response has a status (4|5)\d\d/.test(text)
  )
}

export { expect }

export interface Reset {
  /** the first-run state: no nodes, no subscriptions, entry off */
  fresh?: boolean
  /** how many of the sample nodes stay, 0 to 3 */
  nodes?: number
  maxNodes?: number
  entry?: 'off' | 'domestic-offline' | 'vpn-offline' | 'stale' | 'old-routeros'
  /** how long install steps take, as a multiple of the mock's usual */
  pace?: number
  /** an install that didn't finish beside the nodes: "Old install", 192.0.2.77, id 9 */
  unfinished?: boolean
  /** Local node: "on" is the sample data's working entry; left out here, it is off */
  local?: 'off' | 'on' | 'starting' | 'no-port' | 'no-address' | 'bridge-down' | 'target' | 'nat' | 'from-ddns' | 'moved' | 'random-only' | 'legacy' | 'kept' | 'unkept'
  /** false: no outbounds (the sample has five, see mock-outbounds.ts) */
  outbounds?: boolean
  /** how many outbounds may be added (16) */
  outboundLimit?: number
}

/**
 * Puts the mock back to its sample data, or to the state asked for; installs run at twice the usual speed.
 * Local node is off unless a test asks for it, so the nodes' tests see the nodes alone.
 */
export const reset = (request: APIRequestContext, state: Reset = {}) => request.post('/api/__reset', { data: { pace: 0.5, local: 'off', ...state } })

/** The header the page sends on every API call except the job stream; a test calling the API directly needs it too. */
export const PAGE = { 'X-RemoteNodes-UI': '1' }

/** Lets a field take more than its maxlength, which a script or a page of another build could put in it: filling stops at the limit. */
export const liftLimit = (field: Locator) => field.evaluate((el) => el.removeAttribute('maxlength'))

export const dialog = (page: Page, name: string | RegExp) => page.getByRole('dialog', { name })

export const toast = (page: Page, text: string | RegExp) => page.locator('[data-slot="toast"]').filter({ hasText: text })

/** The node cards on the Nodes tab: each links to its node's page. An install that didn't finish has a link too, in a list of its own. */
export const nodeCards = (page: Page) => page.locator('main .grid a[href^="#/nodes/"]')

/** A place's card on the Nodes tab: its link and, beside it, its status dot. */
// includeHidden: an open dialog marks the page behind it aria-hidden, and some checks look past it
export const card = (page: Page, name: string) => page.getByRole('link', { name: new RegExp(`^${name}(?=\\s|$)`), includeHidden: true }).locator('..')

/** The entry's chips on top of the page, a list named by whether entry is on. */
export const entryIs = (page: Page, state: string) => page.getByRole('list', { name: state, exact: true })

/** Picks a language from the header's menu. */
export async function pickLanguage(page: Page, name: 'English' | 'فارسی') {
  await page.getByRole('button', { name: /^(Language|زبان)$/ }).click()
  await page.getByRole('menuitemradio', { name }).click()
}

/** One of the entry's chips: what it is about and how it is doing. */
export const chip = (page: Page, label: string, value: string) =>
  page.getByRole('listitem').filter({ hasText: label }).filter({ hasText: value })

/** The popover that explains a status dot, a badge or a button at its limit; it opens on hover, keyboard focus, a click and a tap. */
export const popover = (page: Page) => page.locator('[data-slot="popover-content"]')

/** Waits for a dialog or a toast to come to rest: it grows or slides into place, and would measure wrong before. */
export const settled = (el: Locator) =>
  el.evaluate(async (node) => {
    let [last, still] = ['', 0]
    while (still < 6) {
      await new Promise(requestAnimationFrame)
      const { x, y, width, height } = node.getBoundingClientRect()
      const now = [x, y, width, height].join()
      still = now === last ? still + 1 : 0
      last = now
    }
  })

/** How tall the area is that a touch in the middle of a control can stray over and still land on it: some look smaller than they are. */
export async function touchHeight(el: Locator): Promise<number> {
  await el.scrollIntoViewIfNeeded()
  return el.evaluate((node) => {
    const box = node.getBoundingClientRect()
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    const lands = (dy: number) => node.contains(document.elementFromPoint(x, y + dy))
    let [up, down] = [0, 0]
    while (up < 60 && lands(-up - 1)) up += 1
    while (down < 60 && lands(down + 1)) down += 1
    return up + down + 1
  })
}

/** The contrast ratio of an element's text on what is behind it (its own and its ancestors' backgrounds, blended). */
export const contrast = (el: Locator) =>
  el.first().evaluate((node) => {
    // painted on a canvas, so a colour in any notation (oklab, color-mix) comes back as rgb
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const parse = (c: string) => {
      canvas.clearRect(0, 0, 1, 1)
      canvas.fillStyle = c
      canvas.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
      return { r, g, b, a: a / 255 }
    }
    const chain: Element[] = []
    for (let e: Element | null = node; e; e = e.parentElement) chain.unshift(e)
    // from the page down: each background lies over the last
    let bg = { r: 255, g: 255, b: 255 }
    for (const e of chain) {
      const c = parse(getComputedStyle(e).backgroundColor)
      bg = { r: c.r * c.a + bg.r * (1 - c.a), g: c.g * c.a + bg.g * (1 - c.a), b: c.b * c.a + bg.b * (1 - c.a) }
    }
    const fg = parse(getComputedStyle(node).color)
    const lum = (c: { r: number; g: number; b: number }) => {
      const f = (v: number) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
    }
    const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a)
    return (hi + 0.05) / (lo + 0.05)
  })

/** The question that has just opened, at rest and with the focus in it: it hears no Escape in its first few frames. */
export async function question(page: Page): Promise<Locator> {
  const q = page.getByRole('alertdialog')
  await expect(q.locator(':focus')).toHaveCount(1)
  await settled(q)
  return q
}

export const attention = (page: Page) => page.getByRole('region', { name: /Needs attention|نیاز به توجه/ })

/** Opens the Add node dialog once the page has loaded the list (the button works before, but the name needs it). */
export async function openAddNode(page: Page, name: string | RegExp = 'Add node') {
  await page.goto('/')
  await page.getByRole('button', { name }).click()
}

/** Fills the add-node form with the address and a password; the rest keeps its defaults. */
export async function fillAddNode(page: Page, host: string, password = 'a-password') {
  const d = dialog(page, /Add a node|افزودن نود/)
  await d.getByLabel(/Server address|آدرس سرور/).fill(host)
  await d.locator('input[type="password"]').fill(password)
  return d
}

/**
 * Whether any component's hook state on the page still holds `text` (a secret
 * kept too long). Walks Preact's tree from the root: the root element keeps its
 * vnode in `__k`, vnodes keep children in `__k` and their component in `__c`,
 * and a component keeps its hooks in `__H.__`, each with its value in `__`
 * (and a pending value in `__N`). These names are fixed by Preact's mangle map.
 */
export function stateHolds(page: Page, text: string) {
  return page.evaluate((needle) => {
    const holds = (v: unknown, depth: number): boolean => {
      if (typeof v === 'string') return v.includes(needle)
      if (!v || typeof v !== 'object' || depth > 4 || v instanceof Node) return false
      return Object.values(v).some((x) => holds(x, depth + 1))
    }
    const root = document.getElementById('root') as any
    // the whole tree, so a mounted component that renders nothing (a closed dialog) is seen too
    const stack: any[] = root?.__k ? [root.__k] : []
    if (!stack.length) throw new Error('no Preact tree on #root: did the internals change?')
    const seen = new Set<unknown>()
    let hooks = 0
    while (stack.length) {
      const v = stack.pop()
      if (!v || typeof v !== 'object' || seen.has(v)) continue
      seen.add(v)
      if (Array.isArray(v.__k)) stack.push(...v.__k)
      const list = v.__c?.__H?.__
      if (!Array.isArray(list)) continue
      hooks += list.length
      for (const h of list) if (holds(h.__, 0) || holds(h.__N, 0)) return true
    }
    // a walk that finds no hooks at all is looking in the wrong place
    if (!hooks) throw new Error('no hook state found: did the internals change?')
    return false
  }, text)
}

/**
 * Where in the browser `text` is kept, other than in the page's own memory: the two storages, every IndexedDB
 * database (each store read whole), the cookies, the address, the history entry and the window's name.
 * Empty when it is nowhere, which is what a login typed into a dialog has to be, the whole time.
 */
export function leaks(page: Page, text: string) {
  return page.evaluate(async (needle) => {
    const found: string[] = []
    const has = (v: unknown) => JSON.stringify(v ?? null).includes(needle) || String(v ?? '').includes(needle)
    for (const [name, store] of [['localStorage', window.localStorage], ['sessionStorage', window.sessionStorage]] as const) {
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i)!
        if (k.includes(needle) || (store.getItem(k) ?? '').includes(needle)) found.push(`${name}[${k}]`)
      }
    }
    if (has(document.cookie)) found.push('cookie')
    if (has(location.href)) found.push('url')
    if (has(history.state)) found.push('history.state')
    if (has(window.name)) found.push('window.name')
    if (has(document.title)) found.push('title')
    const dbs = (await indexedDB.databases?.()) ?? []
    for (const info of dbs) {
      if (!info.name) continue
      const db: IDBDatabase = await new Promise((resolve, reject) => {
        const r = indexedDB.open(info.name!)
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
      })
      for (const store of Array.from(db.objectStoreNames)) {
        const rows: unknown[] = await new Promise((resolve, reject) => {
          const q = db.transaction(store).objectStore(store).getAll()
          q.onsuccess = () => resolve(q.result)
          q.onerror = () => reject(q.error)
        })
        if (has(rows)) found.push(`indexedDB[${info.name}/${store}]`)
      }
      db.close()
    }
    return found
  }, text)
}

/**
 * Whether the page's JavaScript heap holds `text` anywhere, after a garbage collection: in a component's state,
 * in a closure that something kept, in a string no one let go of. A heap snapshot lists every string, so this
 * sees what stateHolds' walk over the component tree cannot, and it is the check that a login is gone once its
 * dialog is. Chromium only, which is what both projects run.
 */
export async function heapHolds(page: Page, text: string): Promise<boolean> {
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('HeapProfiler.enable')
    await cdp.send('HeapProfiler.collectGarbage')
    let snapshot = ''
    cdp.on('HeapProfiler.addHeapSnapshotChunk', (e) => {
      snapshot += e.chunk
    })
    await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
    return snapshot.includes(text)
  } finally {
    await cdp.detach().catch(() => {})
  }
}
