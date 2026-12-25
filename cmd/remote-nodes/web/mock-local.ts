// The mock's answers for the router's own entry, "This router": what it is and how it is doing, the calls
// that change it, its list of subscriptions and their links. mock-api.ts calls localApi() on every request.
// Development only; never built into the page.
//
// In the mock's own sets the router is place 0: a subscription is on it when `on` has 0, and has a
// connection there when `onlineOn` is 0. Nothing here is a job, as on the hub.
//
// The sample data has it working, with five subscriptions on it and two of them connected. A reset picks
// another state with { local }:
//   "off"          switched off, as on a first run (what the e2e fixture resets to unless a test asks otherwise)
//   "starting"     switched on a moment ago: the router has not opened the port yet (it does after a few seconds)
//   "no-port"      the router never opened the port
//   "no-address"   behind another router whose public address isn't known, and nothing set by hand, so no link can be made
//   "bridge-down"  the router's Xray is not running
//   "target"       the router found no Reality target that works
//   "nat"          working, behind another router, on the public address IP Cloud last saw
//   "from-ddns"    working, updated from a release whose links carried the IP Cloud name: they have to be shared again
//   "moved"        working, on a new address since the links were shared
//   "random-only"  working, with a router script from before that can only pick a port at random
//   "legacy"       working, on www.google.com, a foreign default an older release chose
//   "kept"         working, moved off that default onto a popular Iranian site, still accepting the old name
//   "unkept"       on that default, and no popular Iranian site found keeps the shared links
// Whatever the state, entry being off (reset with { entry }) pauses it, as on the hub.
//
// Turning it on, and asking for a new port, take a few seconds of "starting" here where the router takes
// up to a minute. Ports 80 and 8080 stand for ones another forward on the router uses: given, they are
// refused, and the router keeps the port it has. Reality targets follow the node mock: one containing "fail" or "big" doesn't pass.
import { randomUUID } from 'node:crypto'
import type { HandshakeCheck, Link, Local, LocalReason, LocalState, NodeEvent, NodeSubscription, SubscriptionLocal, TargetSource, Traffic } from './src/lib/api'
import { entryIsOn, stepPace, stoppedOf, subs, XRAY_VERSION, type MockSub } from './mock-api'
import { localRouteOf } from './mock-outbounds'

const DAY = 86400e3
const H = 3600e3
const MB = 1e6
const GB = 1e9
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')

/** The router as a place in the mock's sets of node ids. */
export const ROUTER = 0

export type LocalMode = 'off' | 'on' | 'starting' | 'no-port' | 'no-address' | 'bridge-down' | 'target' | 'nat' | 'from-ddns' | 'moved' | 'random-only' | 'legacy' | 'kept' | 'unkept'

interface State {
  enabled: boolean
  mode: LocalMode
  ownHost: string
  /** what the links shared before carry, while they have to be shared again: an address, or 'ddns' */
  oldHost: string
  publicAddr: string
  domesticAddr: string
  port: number | null
  /** when the router opens the port it was asked for; 0 when none is waited for */
  portAt: number
  /** the port given, 0 for one at random */
  wanted: number
  /** the last port given that another forward uses, so the router kept its own */
  taken: number | null
  target: string
  /** a server name of its own; '' is the target's */
  sni: string
  /** how the target was chosen */
  source?: TargetSource
  /** old server names it still accepts */
  kept: string[]
  publicKey: string
  shortId: string
  /** when its Xray started */
  startedAt: number
  events: NodeEvent[]
  rate: { up: number; down: number }
  today: { up: number; down: number }
  month: { up: number; down: number }
}

const randomKey = () => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  return Array.from({ length: 43 }, () => chars[Math.floor(Math.random() * chars.length)]).join('')
}
const randomHex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('')
/** ports another forward on the router uses */
const FORWARDED = [80, 8080]

const randomPort = (not: number | null) => {
  for (;;) {
    const p = 20000 + Math.floor(Math.random() * 40000)
    if (p !== not) return p
  }
}

let s: State = blank()

function blank(): State {
  return {
    enabled: false,
    mode: 'off',
    ownHost: '',
    oldHost: '',
    publicAddr: '198.51.100.24',
    domesticAddr: '198.51.100.24',
    port: null,
    portAt: 0,
    wanted: 0,
    taken: null,
    target: '',
    sni: '',
    kept: [],
    publicKey: '',
    shortId: '',
    startedAt: 0,
    events: [],
    rate: { up: 0, down: 0 },
    today: { up: 0, down: 0 },
    month: { up: 0, down: 0 },
  }
}

const event = (kind: string, detail = '', at = Date.now()) => {
  s.events.push({ at: iso(at), kind, detail })
  s.events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}

/** Sets the entry up for a reset. `mode` left out is the sample data: working. */
export function seedLocal(mode: LocalMode = 'on') {
  const now = Date.now()
  s = blank()
  s.mode = mode
  if (mode === 'off') return
  s.enabled = true
  s.publicKey = 'Hq3vT9mXb2KdR7wLpN5sYc8ZfA1eJ4uG6oQ0iVtBnMk'
  s.shortId = '9f3a1c7e'
  s.target = 'www.example.com:443'
  s.port = 41873
  s.startedAt = now - 6 * DAY - 4 * H
  s.rate = { up: 96_000, down: 640_000 }
  s.today = { up: 0.3 * GB, down: 1.0 * GB }
  s.month = { up: 38 * GB, down: 212 * GB }
  event('local_on', '', now - 6 * DAY - 4 * H)
  event('port_opened', '41873', now - 6 * DAY - 4 * H + 40e3)
  event('subscription_on', 'Sara', now - 2 * H)
  if (mode === 'starting') {
    s.port = null
    s.portAt = now + 4000 * stepPace()
    s.events = [{ at: iso(now), kind: 'local_on', detail: '' }]
  }
  if (mode === 'no-port') s.port = null
  if (mode === 'no-address') Object.assign(s, { domesticAddr: '192.168.1.20', publicAddr: '' })
  if (mode === 'target') s.target = ''
  if (mode === 'nat') s.domesticAddr = '192.168.1.20'
  if (mode === 'from-ddns') s.oldHost = 'ddns'
  if (mode === 'moved') s.oldHost = '198.51.100.7'
  if (mode === 'legacy' || mode === 'unkept') Object.assign(s, { target: 'www.google.com:443', source: 'legacy' })
  if (mode === 'kept') Object.assign(s, { target: 'www.digikala.com:443', source: 'site', kept: ['www.google.com'] })
}

/** The subscriptions the sample data has on the router, and the two connected to it. Called after the subscriptions are made. */
export function seedLocalSubscriptions() {
  if (!s.enabled) return
  const now = Date.now()
  for (const name of ['Sara', 'Ali', 'Mina', 'Parsa', 'Dana']) subs.find((x) => x.name === name)?.on.add(ROUTER)
  const online = (name: string, conns: number) => {
    const x = subs.find((y) => y.name === name)
    if (x) Object.assign(x, { onlineOn: ROUTER, conns, lastSeen: now })
  }
  online('Mina', 2)
  online('Parsa', 1)
}

// --- how it is doing ---------------------------------------------------------------

function settle() {
  if (s.portAt && Date.now() >= s.portAt) {
    s.portAt = 0
    if (s.mode === 'starting') s.mode = 'on'
    if (!s.startedAt) s.startedAt = Date.now()
    if (s.wanted && FORWARDED.includes(s.wanted)) {
      s.taken = s.wanted
      event('port_refused', String(s.wanted))
    } else {
      s.port = s.wanted || randomPort(s.port)
      event('port_opened', String(s.port))
    }
    s.wanted = 0
  }
}

function stateOf(): { state: LocalState; reason: LocalReason; detail: string } {
  settle()
  const is = (state: LocalState, reason: LocalReason = '', detail = '') => ({ state, reason, detail })
  if (!s.enabled) return is('off')
  if (!s.target) return s.mode === 'target' ? is('attention', 'target_failed', 'none of the 6 sites tried works as a Reality target from this router') : is('starting', 'choosing_target')
  if (!entryIsOn()) return is('attention', 'entry_off')
  if (s.portAt) return is('starting', 'waiting_router')
  if (s.port === null) return is('attention', 'no_port')
  if (!host()) return is('attention', 'no_address')
  if (s.mode === 'bridge-down') return is('attention', 'bridge_down')
  return is('working')
}

const working = () => stateOf().state === 'working'
const behindNat = () => s.domesticAddr.startsWith('192.168.')
/** The router's own address: its own on the Domestic link, else the one IP Cloud last saw. */
const autoHost = () => (behindNat() ? s.publicAddr : s.domesticAddr)
const host = () => s.ownHost || autoHost()

const enabledHere = () => subs.filter((x) => x.on.has(ROUTER))
const onlineHere = () => enabledHere().filter((x) => x.onlineOn === ROUTER)

export const localBrief = () => ({ enabled: s.enabled, state: stateOf().state })
export const localEnabled = () => s.enabled
/** The entry answers, so who is connected to it is known. */
export const localLive = () => working()

export function localView(): Local {
  const st = stateOf()
  const live = st.state === 'working'
  const online = onlineHere()
  return {
    enabled: s.enabled,
    ...st,
    host: host(),
    hostSource: s.ownHost ? 'own' : !autoHost() ? '' : behindNat() ? 'public' : 'domestic',
    ownHost: s.ownHost,
    oldHost: !s.ownHost && enabledHere().length ? s.oldHost : '',
    publicAddr: s.enabled ? s.publicAddr : '',
    domesticAddr: s.enabled ? s.domesticAddr : '',
    behindNat: s.enabled && behindNat(),
    port: s.enabled ? s.port : null,
    canChoosePort: s.mode !== 'random-only',
    // the answer to the last request, so none while one is under way
    portRefused: s.portAt ? null : s.taken,
    handshakeTarget: s.target,
    // as the hub sends it: empty unless it has a server name of its own
    sni: s.sni,
    sniCustom: !!s.sni,
    targetSource: s.source,
    keptNames: s.kept.length ? s.kept : undefined,
    targetUnkept: (s.mode === 'unkept' && s.source === 'legacy') || undefined,
    publicKey: s.publicKey,
    shortId: s.shortId,
    subscriptionCount: enabledHere().length,
    usage: {
      live,
      online: live ? online.length : 0,
      connections: live ? online.reduce((n, x) => n + x.conns, 0) : 0,
      rateUp: live ? Math.round(s.rate.up) : 0,
      rateDown: live ? Math.round(s.rate.down) : 0,
      todayUp: Math.round(s.today.up),
      todayDown: Math.round(s.today.down),
      monthUp: Math.round(s.month.up),
      monthDown: Math.round(s.month.down),
      updatedAt: live ? iso(Date.now() - 2000) : null,
    },
    xrayVersion: XRAY_VERSION,
    uptimeSec: live && s.startedAt ? Math.floor((Date.now() - s.startedAt) / 1000) : 0,
    events: s.events.slice(0, 50),
    outboundId: localRouteOf(),
  }
}

const split = (total: number) => {
  const up = Math.round(total * 0.25)
  return { up, down: Math.round(total) - up }
}

/** A subscription's row on the entry, for the subscription's own view; null while the entry is off. */
export function subscriptionLocal(x: MockSub): SubscriptionLocal | null {
  if (!s.enabled) return null
  const enabled = x.on.has(ROUTER)
  const known = enabled && working()
  const online = x.onlineOn === ROUTER
  const today = enabled ? split(x.today * 0.3) : { up: 0, down: 0 }
  const month = split(x.month * 0.3)
  return {
    enabled,
    online: known ? online : null,
    connections: known ? (online ? x.conns : 0) : null,
    lastSeenAt: x.lastSeen ? iso(x.lastSeen) : null,
    todayUp: today.up,
    todayDown: today.down,
    monthUp: month.up,
    monthDown: month.down,
  }
}

function listView(x: MockSub): NodeSubscription {
  const row = subscriptionLocal(x)
  return {
    id: x.id,
    name: x.name,
    enabled: x.on.has(ROUTER),
    stopped: stoppedOf(x),
    trafficLimit: x.limit,
    trafficUsed: x.used,
    expiresAt: x.endsAt === null ? null : iso(x.endsAt),
    online: row?.online ?? null,
    connections: row?.connections ?? null,
    lastSeenAt: row?.lastSeenAt ?? null,
    todayUp: row?.todayUp ?? 0,
    todayDown: row?.todayDown ?? 0,
    monthUp: row?.monthUp ?? 0,
    monthDown: row?.monthDown ?? 0,
  }
}

function traffic(): Traffic {
  const stepSec = 15
  const step = stepSec * 1000
  const last = Math.floor(Date.now() / step)
  const samples: Traffic['samples'] = []
  if (working()) {
    for (let k = last - 60; k <= last; k++) {
      // the same reading for the same step every time it is asked, so the line scrolls instead of jumping
      const wave = (seed: number) => 0.5 + 0.5 * Math.sin(k / 5 + seed) * Math.cos(k / 17 + seed * 3)
      samples.push({ at: iso(k * step), down: Math.round((0.3 + 0.5 * wave(1)) * MB), up: Math.round((0.05 + 0.08 * wave(2)) * MB) })
    }
  }
  return { stepSec, samples }
}

/** The numbers move while it works, like a node's. */
export function tickLocal() {
  if (!working()) return
  s.rate = { up: 60_000 + Math.random() * 80_000, down: 400_000 + Math.random() * 500_000 }
  s.today = { up: s.today.up + s.rate.up * 2.5, down: s.today.down + s.rate.down * 2.5 }
  s.month = { up: s.month.up + s.rate.up * 2.5, down: s.month.down + s.rate.down * 2.5 }
}

// --- links ---------------------------------------------------------------------------

// by subscription object, so a reset (which makes new ones) starts every link afresh
const ids = new WeakMap<object, string>()
const linkId = (x: MockSub, replace = false) => {
  if (replace || !ids.has(x)) ids.set(x, randomUUID())
  return ids.get(x)!
}

const vless = (id: string, name: string) =>
  `vless://${id}@${host()}:${s.port}?encryption=none&flow=xtls-rprx-vision&security=reality&sni=${s.sni || s.target.split(':')[0]}&fp=chrome&pbk=${s.publicKey}&sid=${s.shortId}&type=tcp#${encodeURIComponent(name)}`

// --- the calls -----------------------------------------------------------------------

const TARGET = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?:\d{1,5}$/
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/

function handshake(target: string): HandshakeCheck {
  if (target.includes('fail'))
    return { ok: false, tls13: false, x25519: false, handshakeBytes: 0, latencyMs: 0, error: `${target} did not complete a TLS 1.3 handshake: remote error: tls: protocol version not supported` }
  if (target.includes('big')) return { ok: false, tls13: true, x25519: true, handshakeBytes: 9632, latencyMs: 71, error: 'the handshake is 9.4 KB, over the 8 KB limit' }
  return { ok: true, tls13: true, x25519: true, handshakeBytes: 4200, latencyMs: 38, error: '' }
}

export interface LocalCall {
  method: string
  /** without the leading slash and the query: "local/settings" */
  path: string
  body: Record<string, any>
  send: (status: number, data: unknown) => void
  fail: (status: number, code: string, error: string, extra?: object) => void
  /** the subscription as the list shows it, for the switch's answer */
  view: (x: MockSub) => unknown
}

const OFF = 'This router is switched off.'

/** Answers the call and returns true when it is one of the entry's, else returns false and touches nothing. */
export function localApi({ method, path, body, send, fail, view }: LocalCall): boolean {
  const reply = (status: number, data: unknown) => (send(status, data), true)
  const refuse = (status: number, code: string, error: string, extra?: object) => (fail(status, code, error, extra), true)

  if (path === 'local' && method === 'GET') return reply(200, localView())
  if (path === 'local/subscriptions' && method === 'GET') return reply(200, subs.map(listView))
  if (path === 'local/traffic' && method === 'GET') return reply(200, traffic())

  if (path === 'local' && method === 'PUT') {
    if (typeof body.enabled !== 'boolean') return refuse(400, 'bad_request', 'enabled must be true or false.')
    if (body.enabled && !s.enabled) {
      s.enabled = true
      s.mode = 'on'
      // keys are made the first time, and kept through off and on
      if (!s.publicKey) Object.assign(s, { publicKey: randomKey(), shortId: randomHex(8) })
      if (!s.target) s.target = 'www.example.com:443'
      // the port is kept through off and on too; the router needs a moment to open it again
      if (s.port === null) s.portAt = Date.now() + 2500 * stepPace()
      s.startedAt = Date.now()
      event('local_on')
    } else if (!body.enabled && s.enabled) {
      s.enabled = false
      s.portAt = 0
      for (const x of subs) if (x.onlineOn === ROUTER) Object.assign(x, { onlineOn: null, conns: 0 })
      event('local_off')
    }
    return reply(200, localView())
  }

  if (path === 'local/settings' && method === 'PATCH') {
    const { host: name, handshakeTarget, sni } = body
    if (name === undefined && handshakeTarget === undefined && sni === undefined) return refuse(400, 'bad_request', 'There is nothing to change.')
    if (name !== undefined && name !== '' && !(typeof name === 'string' && (HOST.test(name) || IPV4.test(name)))) return refuse(400, 'bad_request', 'Give a host name, such as home.example.com, or an IPv4 address.')
    if (sni !== undefined && sni !== '' && !(typeof sni === 'string' && HOST.test(sni))) return refuse(400, 'bad_request', 'Give a host name, such as cdn.example.com.')
    if (handshakeTarget !== undefined && handshakeTarget !== '') {
      if (typeof handshakeTarget !== 'string' || !TARGET.test(handshakeTarget)) return refuse(400, 'bad_request', 'give the target as host:port, such as www.example.com:443')
      const result = handshake(handshakeTarget)
      if (!result.ok) return refuse(409, 'reality_target_failed', result.error, { errorInfo: { target: handshakeTarget, reason: result.error } })
    }
    if (name !== undefined && name !== s.ownHost) {
      s.ownHost = name
      s.oldHost = ''
      event('host_changed', name)
    }
    if (handshakeTarget !== undefined && handshakeTarget !== s.target) {
      // left to the router, it finds one at once here
      s.target = handshakeTarget || 'www.example.org:443'
      s.source = handshakeTarget ? 'typed' : 'site'
      s.sni = ''
      if (s.mode === 'target') s.mode = 'on'
      event('target_changed', s.target)
    }
    if (sni !== undefined) s.sni = sni === s.target.split(':')[0] ? '' : sni
    return reply(200, localView())
  }

  if (path === 'local/new-port' && method === 'POST') {
    if (!s.enabled) return refuse(409, 'local_off', OFF)
    Object.assign(s, { portAt: Date.now() + 2500 * stepPace(), wanted: 0, taken: null })
    event('port_requested')
    return reply(200, localView())
  }

  if (path === 'local/port' && method === 'PUT') {
    const port = body.port
    if (typeof port !== 'number') return refuse(400, 'bad_request', 'port must be a number from 1 to 65535.')
    if (!s.enabled) return refuse(409, 'local_off', OFF)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return refuse(400, 'bad_request', 'A port is a number from 1 to 65535.')
    if (s.mode === 'random-only') {
      return refuse(400, 'bad_request', "The router's side of the plugin can only pick a port at random. Update the plugin to give one of your own.")
    }
    if (port === s.port) return refuse(400, 'bad_request', `This router already uses port ${port}.`)
    Object.assign(s, { portAt: Date.now() + 2500 * stepPace(), wanted: port, taken: null })
    event('port_requested', String(port))
    return reply(200, localView())
  }

  if (path === 'local/rotate-keys' && method === 'POST') {
    Object.assign(s, { publicKey: randomKey(), shortId: randomHex(8) })
    event('keys_rotated')
    return reply(200, localView())
  }

  if (path === 'local/forget-old-names' && method === 'POST') {
    if (!s.kept.length) return refuse(400, 'bad_request', 'the entry accepts no old server names')
    s.kept = []
    return reply(200, localView())
  }

  if (path === 'local/links-shared' && method === 'POST') {
    s.oldHost = ''
    return reply(200, localView())
  }

  if (path === 'local/handshake-check' && method === 'POST') {
    const target = body.target
    if (typeof target !== 'string' || !TARGET.test(target)) return refuse(400, 'bad_request', 'give the target as host:port, such as www.example.com:443')
    return reply(200, handshake(target))
  }

  const m = path.match(/^subscriptions\/(\d+)\/local(?:\/(link|replace-link))?$/)
  if (!m) return false
  const x = subs.find((y) => y.id === Number(m[1]))
  if (!x) return refuse(404, 'not_found', 'no such subscription')

  if (!m[2] && method === 'PUT') {
    if (typeof body.enabled !== 'boolean') return refuse(400, 'bad_request', 'enabled must be true or false.')
    if (!s.enabled) return refuse(409, 'local_off', OFF)
    if (body.enabled) {
      x.on.add(ROUTER)
      // as at a node, on takes away an end date that has passed
      if (x.endsAt !== null && x.endsAt <= Date.now()) x.endsAt = null
    } else {
      x.on.delete(ROUTER)
      if (x.onlineOn === ROUTER) Object.assign(x, { onlineOn: null, conns: 0 })
    }
    event(body.enabled ? 'subscription_on' : 'subscription_off', x.name)
    return reply(200, view(x))
  }

  if ((m[2] === 'link' && method === 'GET') || (m[2] === 'replace-link' && method === 'POST')) {
    if (!s.enabled) return refuse(409, 'local_off', OFF)
    // a link exists while the subscription is on for the entry
    if (!x.on.has(ROUTER)) return refuse(404, 'not_found', 'no link for this subscription on this router')
    if (!host() || s.port === null) return refuse(409, 'no_address', 'This router has no address or no port to put in a link yet.')
    const out: Link = { nodeId: 0, nodeName: '', local: true, vless: vless(linkId(x, m[2] === 'replace-link'), x.name) }
    return reply(200, out)
  }

  return false
}
