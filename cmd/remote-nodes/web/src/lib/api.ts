// Typed calls to the plugin's API. URLs are relative, so they resolve against
// the <base href> the server injects (the panel's plugin path).

import { backupFileName } from './backup'

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message)
  }

  /** The server's error code ("node_limit", "host_key_changed", ...), or "" when it sent none. */
  get code() {
    return typeof this.body.code === 'string' ? this.body.code : ''
  }

  /** The node is down and the call needs an SSH login (or force). */
  get needLogin() {
    return this.body.needLogin === true || this.code === 'needs_login'
  }
}

// Another site's page can't send this without a preflight, which the panel refuses.
// Every call carries it except the job event stream (see followJob).
const OWN = { 'X-RemoteNodes-UI': '1' }

function failure(status: number, data: Record<string, unknown> | null) {
  const message = typeof data?.error === 'string' && data.error ? data.error : undefined
  return new ApiError(message ?? `Request failed (${status})`, status, data ?? {})
}

const call = (method: string, path: string, body?: unknown) =>
  fetch(`api/${path}`, {
    method,
    headers: body === undefined ? OWN : { ...OWN, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await call(method, path, body)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw failure(res.status, data)
  return data as T
}

export interface Started {
  jobId: string
}

export type Reach = 'online' | 'offline' | 'missing'

export interface Entry {
  /** the domestic link and the VPN are both usable */
  on: boolean
  domestic: Reach
  vpn: { state: Reach; kind: 'wireguard' | 'l2tp' | 'openvpn' | 'other' | ''; label: string }
  bridge: 'running' | 'waiting' | 'stopped'
  routerOS: { version: string; min: string; ok: boolean }
  routes: { address: string; usedFor: 'downloads' | 'entry-exit' | 'nodes'; via: 'foreign' | 'vpn' | 'domestic'; ready: boolean }[]
  /** when the router script last reported */
  checkedAt: string | null
  /** the report is older than 15 minutes */
  stale: boolean
}

export interface AppConfig {
  version: string
  commit: string
  maxNodes: number
  nodeCount: number
  maxSubscriptions: number
  subscriptionCount: number
  entry: Entry
  backup: { lastExportAt: string | null }
  /** the one Xray version this plugin installs, such as "26.10.21" */
  xray: string
  /** the router's own entry, in brief */
  local: { enabled: boolean; state: LocalState }
}

export type LocalState = 'off' | 'starting' | 'working' | 'attention'

export type LocalReason =
  | ''
  | 'choosing_target'
  | 'waiting_router'
  | 'entry_off'
  | 'no_port'
  | 'no_address'
  | 'bridge_down'
  | 'target_failed'

/** The router's own entry, "This router" on the page: subscriptions connect to it straight, with no node. */
export interface Local {
  enabled: boolean
  state: LocalState
  /** why it is starting or needs attention, '' otherwise */
  reason: LocalReason
  /** a sentence with more, when there is more to say */
  detail: string
  /** what its links carry: the name or address set by hand, else the router's own address, else '' */
  host: string
  /** own: set by hand; domestic: the router's address on the Domestic link; public: the one IP Cloud last saw, for a router behind another one */
  hostSource: 'own' | 'domestic' | 'public' | ''
  /** the one set by hand, '' when none */
  ownHost: string
  /** what the links shared before carry, while they have to be shared again: an address, or 'ddns' for the router's IP Cloud name */
  oldHost: string
  /** the router as IP Cloud last saw it */
  publicAddr: string
  /** the router's own address on the Domestic link */
  domesticAddr: string
  /** the internet can't reach that one: another router sits in front and has to forward the port too */
  behindNat: boolean
  /** on the Domestic link; null while the router has opened none */
  port: number | null
  /** the router's script takes a port of the person's own; an older one only picks one at random */
  canChoosePort: boolean
  /** the last port given that the router left alone because another forward on it uses it; null when none */
  portRefused: number | null
  handshakeTarget: string
  /** how its target was chosen: site (the router chose it), typed, or legacy (an old foreign default it replaces) */
  targetSource?: TargetSource
  /** old server names it still accepts for links shared before its target changed */
  keptNames?: string[]
  /** the router found no popular Iranian site that keeps the shared links, so it left an old foreign target as it is; it tries again in a week */
  targetUnkept?: boolean
  sni: string
  sniCustom: boolean
  publicKey: string
  shortId: string
  /** switched on for it */
  subscriptionCount: number
  usage: NodeUsage
  xrayVersion: string
  uptimeSec: number
  events?: NodeEvent[]
  /** the outbound its traffic leaves through; 0 (or missing, from an older hub) is the router's VPN */
  outboundId?: number
}

/** A subscription on the router's own entry: what a SubscriptionNode is for a node. */
export interface SubscriptionLocal {
  enabled: boolean
  /** null: the entry isn't answering, so unknown */
  online: boolean | null
  connections: number | null
  lastSeenAt: string | null
  todayUp: number
  todayDown: number
  monthUp: number
  monthDown: number
}

export interface ProbeRequest {
  host: string
  sshPort: number
  sshUser: string
}

export interface ProbeResult {
  fingerprint: string
  status: 'new' | 'known' | 'changed'
}

export interface Login {
  sshPort: number
  sshUser: string
  password?: string
  privateKey?: string
  passphrase?: string
  hostKey: string
}

export interface InstallRequest extends Login {
  name: string
  host: string
  /** 443 when left out */
  entryPort?: number
  /**
   * The person agreed that an Xray the server runs of its own may be taken over: stopped, its config, service
   * and drop-ins removed with no copy kept, its binary replaced unless it is the pinned build. Left out is no.
   */
  takeOverXray?: boolean
  /**
   * The Reality target the node is to use, host:port. The node checks it during the install, which fails at that
   * step if the node can't use it (reality_target_failed). Left out, the node chooses one.
   */
  handshakeTarget?: string
}

export interface RemoveRequest {
  /** forget the node without touching the server */
  force?: boolean
  login?: Login
}

export type JobState = 'running' | 'ok' | 'failed'

export interface JobStep {
  /** what the page words the step by: stable, lower-case words joined by underscores ("upload_agent") */
  key: string
  /** the step in the hub's English, which the page shows for a key it has no words for */
  name: string
  state: JobState | 'pending'
  /** may start with a percentage: "62% · 8.4 of 13.6 MB" */
  detail?: string
}

export type JobKind = 'install' | 'update-agent' | 'update-xray' | 'renew-cert' | 'rotate-keys' | 'change-settings' | 'find-target' | 'remove'

/** How a node's Reality target was chosen: the plugin found it next to the node, in an Iranian hosting range or among popular Iranian sites; a person typed it; or it is a foreign site an older release chose, which the router replaces. */
export type TargetSource = 'nearby' | 'range' | 'site' | 'typed' | 'legacy'

/** What an install was asked for, but the login's secrets: enough to offer the same install again. */
export interface InstallForm {
  name: string
  host: string
  sshPort: number
  sshUser: string
  entryPort: number
  /** the Reality target that was asked for, host:port; missing when the node was to choose */
  handshakeTarget?: string
}

/**
 * The facts of a failed job's error that the page needs beyond its code, sent by the hub from its typed errors.
 * Every field is optional, a job has the ones its error has, and none holds a secret.
 */
export interface ErrorInfo {
  /** port_in_use: the port, whose it is, and the process that holds it on the server when the server says */
  port?: number
  role?: 'agent' | 'entry'
  process?: string
  /** host_key_changed: the fingerprint that was agreed to, and the one the server shows now */
  pinnedKey?: string
  shownKey?: string
  /** server_has_xray: what was found, the version of the binary at the standard path, and whether it is the pinned build */
  found?: ('binary' | 'unit' | 'process')[]
  xrayVersion?: string
  sameBuild?: boolean
  /** server_is_node: the node that is on the server already */
  nodeId?: number
  nodeName?: string
  /** reality_target_failed: the Reality target the node couldn't use, host:port, and why in the node's own words */
  target?: string
  reason?: string
  /** reality_target_failed with no one target: how many sites the node tried, and none worked */
  tried?: number
  /** the install took over the server's own Xray before it failed: that Xray is gone and nothing puts it back */
  tookOver?: boolean
}

export interface Job {
  id: string
  kind: JobKind
  state: JobState
  steps: JobStep[]
  error?: string
  /** a failed job's error code, when it has one the page words ("server_has_xray") */
  code?: string
  /** the facts that go with the code, for the errors that have some */
  errorInfo?: ErrorInfo
  /** 0 or missing while the job has no node (yet) */
  nodeId?: number
  /** the install's node name, else "" */
  target?: string
  startedAt: string
  finishedAt?: string
  /** an install job's form, for "Try again" */
  install?: InstallForm
}

export interface LinkConn {
  name: string
  up: boolean
  since: string | null
  rttMs: number
  streams: number
  lastError: string
}

export interface TunnelState {
  state: 'up' | 'down' | 'off'
  since: string | null
  rttMs: number
  streams: number
  carried: number
  bytesToSubs: number
  bytesFromSubs: number
  dialFailures: number
  reason: '' | 'xray_mismatch' | 'entry_off' | 'bridge_down' | 'agent_down'
}

export interface AgentState {
  version: string
  xrayVersion: string
  uptimeSec: number
  rssBytes: number
  reportedAt: string
  xray: { running: boolean; restarts: number; uptimeSec: number; lastExit: string; crashLoop: boolean }
  settingsApplied: boolean
  lastPushError: string
}

export interface NodeEvent {
  at: string
  kind: string
  detail: string
}

export interface NodeUsage {
  /** the agent reports connections and the numbers are fresh */
  live: boolean
  online: number
  connections: number
  /** bytes per second */
  rateUp: number
  rateDown: number
  todayUp: number
  todayDown: number
  monthUp: number
  monthDown: number
  updatedAt: string | null
}

export interface Node {
  id: number
  name: string
  host: string
  sshPort: number
  sshUser: string
  /** false: installing, or an install that didn't finish (see unfinished) */
  registered: boolean
  createdAt: string
  entryPort: number
  /** host:port of the Reality target */
  handshakeTarget: string
  /** how the hub's daily look at a target it chose went; absent before the first, and for a target a person typed */
  handshakeCheck?: { ok: boolean; checkedAt: string }
  /** how the target was chosen; absent on a node from before the hub said */
  targetSource?: TargetSource
  /** old server names the entry still accepts, so links shared before the target changed keep working */
  keptNames?: string[]
  /** the hub's own search found no site that keeps the shared links, so it left the target as it is; it tries again in a week */
  targetUnkept?: boolean
  sni: string
  /** false: the same as the Reality target's host */
  sniCustom: boolean
  publicKey: string
  shortId: string
  arch: string
  agentVersion: string
  /** as the node reports it */
  xrayVersion: string
  lastSeenAt: string | null
  /** enabled on this node */
  subscriptionCount: number
  tunnel: TunnelState
  agent: AgentState | null
  cert: { notAfter: string; validDays: number; renewsAt: string }
  updates: { agent: boolean; xray: boolean; agentVersion: string; xrayVersion: string }
  usage: NodeUsage
  events?: NodeEvent[]
  /** present while the install job runs: the running step by its key and its English name */
  installing?: { jobId: string; step: number; steps: number; key: string; label: string; percent: number | null }
  /** present for an install that stopped and wasn't cleaned up: no node, only Clean up and Forget work */
  unfinished?: Unfinished
  /** the outbound its traffic leaves through; 0 (or missing, from an older hub) is the router's VPN */
  outboundId?: number
}

/** Why an install stopped: the step by its key and English name, the error, and why the cleanup failed ("" when none ran). */
export interface Unfinished {
  stepKey: string
  step: string
  error: string
  cleanup: string
  at: string | null
}

export interface HandshakeCheck {
  ok: boolean
  tls13: boolean
  x25519: boolean
  handshakeBytes: number
  latencyMs: number
  error: string
}

export interface SubscriptionNode {
  nodeId: number
  enabled: boolean
  /** null: the node is unreachable, so it isn't known */
  online: boolean | null
  connections: number | null
  lastSeenAt: string | null
  todayUp: number
  todayDown: number
  monthUp: number
  monthDown: number
}

/** Why the hub took a subscription off the nodes: its traffic limit was reached, or its end date. */
export type StoppedBy = 'limit' | 'expired'

export interface Subscription {
  id: number
  name: string
  createdAt: string
  /** bytes it may move in all, both ways on every node; 0 is no limit */
  trafficLimit: number
  /** bytes it has moved since its count was last reset */
  trafficUsed: number
  /** when it stops; null is never */
  expiresAt: string | null
  /** set while the hub keeps it off the nodes; its switches stay as they were */
  stopped: StoppedBy | ''
  online: boolean | null
  lastSeenAt: string | null
  todayUp: number
  todayDown: number
  monthUp: number
  monthDown: number
  /** one per registered node */
  nodes: SubscriptionNode[]
  /** on the router's own entry; null while that entry is switched off */
  local: SubscriptionLocal | null
}

/** A subscription as one node's list shows it. */
export interface NodeSubscription {
  id: number
  name: string
  enabled: boolean
  /** set while the hub keeps the subscription off the nodes */
  stopped: StoppedBy | ''
  /** the subscription's own limit and end date, and what it has used on every node, as on the root list */
  trafficLimit: number
  trafficUsed: number
  expiresAt: string | null
  online: boolean | null
  connections: number | null
  lastSeenAt: string | null
  todayUp: number
  todayDown: number
  monthUp: number
  monthDown: number
}

export interface CreateSubscription {
  name: string
  /** the nodes it is switched on for */
  nodeIds: number[]
  /** switched on for the router's own entry too; refused (local_off) while that entry is off */
  local?: boolean
  /** bytes; left out for no limit */
  trafficLimit?: number
  /** an instant, RFC 3339; left out for no end date */
  expiresAt?: string
}

/** What a change to a subscription may carry. What is left out stays; null takes the limit or the date away. */
export interface SubscriptionPatch {
  name?: string
  trafficLimit?: number | null
  expiresAt?: string | null
}

export interface Link {
  nodeId: number
  nodeName: string
  /** the link of the router's own entry, which has no node */
  local?: boolean
  vless: string
}

export interface Traffic {
  stepSec: number
  /** down is the way to the subscriptions */
  samples: { at: string; up: number; down: number }[]
}

export interface NodeSettings {
  entryPort?: number
  handshakeTarget?: string
  sni?: string
}

/** What may change on the router's own entry. What is left out stays; an empty string clears it. */
export interface LocalSettings {
  /** the name or address its links carry; '' goes back to the router's own address */
  host?: string
  /** '' lets the router choose one */
  handshakeTarget?: string
  /** '' is the Reality target's own name */
  sni?: string
}

/** Where a subscription can be switched on: a node by its id, or the router's own entry. */
export type PlaceId = number | 'router'

export type OutboundProtocol = 'vless' | 'vmess' | 'trojan' | 'shadowsocks' | 'socks' | 'http'
export type OutboundNetwork = 'tcp' | 'ws' | 'httpupgrade' | 'xhttp'
export type OutboundSecurity = 'none' | 'tls' | 'reality'

/** How to reach an outbound's server. The page reads it from a link or a JSON; the hub checks it. */
export interface OutboundSettings {
  protocol: OutboundProtocol
  /** a host name or an IP address */
  host: string
  port: number
  /** vless and vmess (secret) */
  id: string
  /** trojan and shadowsocks; the login of socks and http (secret) */
  password: string
  username: string
  /** the Shadowsocks cipher, or VMess's: '', auto, aes-128-gcm, chacha20-poly1305 */
  method: string
  /** vless: '' or xtls-rprx-vision */
  flow: string
  network: OutboundNetwork
  path: string
  hostHeader: string
  /** xhttp: '', auto, packet-up, stream-up or stream-one */
  mode: string
  security: OutboundSecurity
  serverName: string
  fingerprint: string
  alpn: string[]
  publicKey: string
  shortId: string
  spiderX: string
}

export type OutboundStatus = 'idle' | 'unknown' | 'up' | 'down'

export interface OutboundState {
  /** idle: nothing leaves through it; unknown: in use, but not checked yet or the bridge isn't running */
  status: OutboundStatus
  /** when up */
  delayMs: number
  /** when down, in the core's words */
  error: string
  /** down with its fallback on: the traffic is leaving through the router's VPN */
  onFallback: boolean
  lastTryAt: string | null
  lastSeenAt: string | null
  /** since the bridge started */
  bytesUp: number
  bytesDown: number
}

/** An outbound as the hub shows it: its settings without the id and the password. */
export interface Outbound extends Omit<OutboundSettings, 'id' | 'password'> {
  id: number
  name: string
  fallback: boolean
  createdAt: string
  /** the start and end of the user id ("7f8b…4e5f"); '' for a password, which the page shows as dots */
  secretHint: string
  /** the nodes that leave through it, and whether This router does */
  usedBy: { nodes: number[]; router: boolean }
  state: OutboundState
}

export interface TestResult {
  ok: boolean
  delayMs?: number
  status?: number
  error?: string
}

/** How the outbounds in use are watched: an address fetched through each, every so many seconds. */
export interface OutboundCheck {
  /** '' is the default */
  url: string
  seconds: number
  defaultUrl: string
}

export interface OutboundList {
  outbounds: Outbound[]
  limit: number
  check: OutboundCheck
}

export interface NewOutbound {
  name: string
  fallback: boolean
  settings: OutboundSettings
}

/** What an edit may carry; settings, when there, replace all of them, secrets included. */
export interface OutboundPatch {
  name?: string
  fallback?: boolean
  settings?: OutboundSettings
}

/** The longest an outbound's name may be, in characters. */
export const MAX_OUTBOUND_NAME = 40

/** The longest a node or subscription name may be, in characters: the hub's model.MaxNameRunes. */
export const MAX_NAME_LENGTH = 64

const node = (id: number) => `nodes/${id}`
const sub = (id: number) => `subscriptions/${id}`

export const api = {
  config: () => request<AppConfig>('GET', 'config'),
  probe: (req: ProbeRequest) => request<ProbeResult>('POST', 'probe', req),
  job: (jobId: string) => request<Job>('GET', `jobs/${encodeURIComponent(jobId)}`),
  jobs: () => request<Job[]>('GET', 'jobs'),
  nodes: () => request<Node[]>('GET', 'nodes'),
  install: (req: InstallRequest) => request<Started>('POST', 'nodes', req),
  node: (id: number) => request<Node>('GET', node(id)),
  rename: (id: number, name: string) => request<Node>('PATCH', node(id), { name }),
  settings: (id: number, s: NodeSettings) => request<Started>('PATCH', `${node(id)}/settings`, s),
  handshakeCheck: (id: number, target: string) => request<HandshakeCheck>('POST', `${node(id)}/handshake-check`, { target }),
  checkUpdates: (id: number) => request<Node>('POST', `${node(id)}/check-updates`),
  update: (id: number, kind: 'agent' | 'xray') => request<Started>('POST', `${node(id)}/update`, { kind }),
  renewCert: (id: number) => request<Started>('POST', `${node(id)}/renew-cert`),
  rotateKeys: (id: number) => request<Started>('POST', `${node(id)}/rotate-keys`),
  /** the node looks for a new Reality target: nearby, then in Iran */
  findTarget: (id: number) => request<Started>('POST', `${node(id)}/find-target`),
  /** the entry stops accepting the old server names it kept */
  forgetOldNames: (id: number) => request<Started>('POST', `${node(id)}/forget-old-names`),
  remove: (id: number, req: RemoveRequest) => request<Started>('POST', `${node(id)}/remove`, req),
  nodeSubscriptions: (id: number) => request<NodeSubscription[]>('GET', `${node(id)}/subscriptions`),
  traffic: (id: number) => request<Traffic>('GET', `${node(id)}/traffic`),
  /** where the node's traffic leaves: an outbound, or 0 for the router's VPN. The bridge restarts. */
  route: (id: number, outboundId: number) => request<Node>('PUT', `${node(id)}/route`, { outboundId }),
}

const outbound = (id: number) => `outbounds/${id}`

export const outbounds = {
  list: () => request<OutboundList>('GET', 'outbounds'),
  create: (o: NewOutbound) => request<Outbound>('POST', 'outbounds', o),
  update: (id: number, patch: OutboundPatch) => request<Outbound>('PATCH', outbound(id), patch),
  /** refused with outbound_in_use while a node or This router leaves through it */
  remove: (id: number) => request<unknown>('DELETE', outbound(id)),
  test: (id: number) => request<TestResult>('POST', `${outbound(id)}/test`),
  /** tries settings that aren't saved yet */
  testSettings: (settings: OutboundSettings) => request<TestResult>('POST', 'outbounds/test', { settings }),
  /** '' goes back to the default address */
  setCheck: (url: string) => request<OutboundCheck>('PUT', 'outbounds/check', { url }),
}

/** The router's own entry. None of these is a job: nothing here signs in to a server. */
export const local = {
  get: () => request<Local>('GET', 'local'),
  /** off keeps its keys and the subscriptions' switches, so on again gives the same links */
  setEnabled: (enabled: boolean) => request<Local>('PUT', 'local', { enabled }),
  settings: (s: LocalSettings) => request<Local>('PATCH', 'local/settings', s),
  /** asks the router for another port: every link changes */
  newPort: () => request<Local>('POST', 'local/new-port'),
  /** asks the router for this port; it keeps the one it has when another forward uses this one */
  choosePort: (port: number) => request<Local>('PUT', 'local/port', { port }),
  rotateKeys: () => request<Local>('POST', 'local/rotate-keys'),
  /** stop accepting the old server names it kept */
  forgetOldNames: () => request<Local>('POST', 'local/forget-old-names'),
  /** the links were shared again since its address changed, so stop asking for it */
  linksShared: () => request<Local>('POST', 'local/links-shared'),
  /** tries a Reality target from the router */
  handshakeCheck: (target: string) => request<HandshakeCheck>('POST', 'local/handshake-check', { target }),
  subscriptions: () => request<NodeSubscription[]>('GET', 'local/subscriptions'),
  traffic: () => request<Traffic>('GET', 'local/traffic'),
  /** where its traffic leaves: an outbound, or 0 for the router's VPN. The bridge restarts. */
  route: (outboundId: number) => request<Local>('PUT', 'local/route', { outboundId }),
}

const place = (id: number, at: PlaceId) => (at === 'router' ? `${sub(id)}/local` : `${sub(id)}/nodes/${at}`)

export const subscriptions = {
  list: () => request<Subscription[]>('GET', 'subscriptions'),
  create: (s: CreateSubscription) => request<Subscription>('POST', 'subscriptions', s),
  rename: (id: number, name: string) => request<Subscription>('PATCH', sub(id), { name }),
  update: (id: number, patch: SubscriptionPatch) => request<Subscription>('PATCH', sub(id), patch),
  /** starts its traffic count again from zero */
  resetUsage: (id: number) => request<Subscription>('POST', `${sub(id)}/reset-usage`),
  remove: (id: number) => request<{ ok: boolean }>('DELETE', sub(id)),
  /** switches it on or off for one node; off removes the client, on adds it back with the same id */
  setNode: (id: number, nodeId: number, enabled: boolean) => request<Subscription>('PUT', `${sub(id)}/nodes/${nodeId}`, { enabled }),
  link: (id: number, nodeId: number) => request<Link>('GET', `${sub(id)}/nodes/${nodeId}/link`),
  /** a new id: the old link stops working */
  replaceLink: (id: number, nodeId: number) => request<Link>('POST', `${sub(id)}/nodes/${nodeId}/replace-link`),
  /** the same three for a place, which is a node or the router's own entry */
  setPlace: (id: number, at: PlaceId, enabled: boolean) => request<Subscription>('PUT', place(id, at), { enabled }),
  linkAt: (id: number, at: PlaceId) => request<Link>('GET', `${place(id, at)}/link`),
  replaceLinkAt: (id: number, at: PlaceId) => request<Link>('POST', `${place(id, at)}/replace-link`),
}

export interface BackupFile {
  name: string
  blob: Blob
}

export const backup = {
  /** The encrypted file, named as the hub names it. */
  async export(passphrase: string): Promise<BackupFile> {
    const res = await call('POST', 'backup/export', { passphrase })
    if (!res.ok) throw failure(res.status, await res.json().catch(() => ({})))
    return { name: backupFileName(res.headers.get('Content-Disposition')), blob: await res.blob() }
  },
  /** Only an empty install takes one. `data` is the file, base64. */
  import: (passphrase: string, data: string) => request<{ ok: boolean; nodes: number }>('POST', 'backup/import', { passphrase, data }),
}

/** The error of a job the plugin no longer knows; the page words it itself. */
export const JOB_LOST = 'job_lost'

/**
 * Follows a job until it ends: over its event stream, or by polling when the
 * stream fails or stays silent. Returns a function that stops following.
 *
 * The stream is an EventSource, which can't send the page's header, so the hub
 * lets this one read-only call through without it (see the API contract).
 */
export function followJob(
  jobId: string,
  onUpdate: (job: Job) => void,
  { pollMs = 1000, silentMs = 5000 } = {},
): () => void {
  let stopped = false
  let polling = false
  let last: Job | null = null
  let source: EventSource | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined

  const deliver = (job: Job) => {
    if (stopped) return
    last = job
    onUpdate(job)
    if (job.state !== 'running') stop()
  }

  const poll = async () => {
    if (stopped) return
    try {
      deliver(await api.job(jobId))
    } catch (e) {
      // a restarted plugin forgets its jobs, so this one will never end
      if (e instanceof ApiError && e.status === 404) {
        return deliver({
          ...(last ?? { id: jobId, kind: 'install', steps: [], startedAt: '' }),
          state: 'failed',
          error: JOB_LOST,
        })
      }
      // anything else is a blip; the next tick tries again
    }
    if (!stopped) timer = setTimeout(poll, pollMs)
  }

  const fallBack = () => {
    clearTimeout(watchdog)
    source?.close()
    source = null
    if (stopped || polling) return
    polling = true
    void poll()
  }

  const stop = () => {
    stopped = true
    clearTimeout(timer)
    clearTimeout(watchdog)
    source?.close()
    source = null
  }

  if (typeof EventSource === 'undefined') {
    fallBack()
  } else {
    source = new EventSource(`api/jobs/${encodeURIComponent(jobId)}/events`)
    source.onmessage = (e) => {
      clearTimeout(watchdog)
      let job: Job
      try {
        job = JSON.parse(e.data)
      } catch {
        return fallBack()
      }
      deliver(job)
    }
    // the stream closes after the final state, which deliver() has already seen
    source.onerror = fallBack
    // a proxy that buffers the stream would show nothing until the job ends
    watchdog = setTimeout(fallBack, silentMs)
  }
  return stop
}
