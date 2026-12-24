/*
 * The Settings page's content: its sections, the cards in each, and what a
 * card's rows show and say about saving. The page, search, the phone list and
 * the ⌘K palette all read from here.
 */
import {
    Activity, Archive, Bell, BellRing, CircleArrowUp, Clock, CloudDownload, Cpu, Database, FileClock, FileText, Fingerprint, Globe, Headphones,
    History, KeyRound, LifeBuoy, Link2, Lock, Network, Package, Radio, Route, Router, Send, Server, Shield, SlidersHorizontal, Split, Users, Wrench,
    type LucideIcon,
} from "lucide-react"
import i18n from "@/i18n"
import { isFarsi, intlLocale } from "@/i18n/format"
import type { SettingsStatus } from "@/lib/api/settings"
import { formatBytes } from "@/lib/utils"
import type { PanelRole } from "@/lib/types/setup"

export type SectionId = "service" | "telegram" | "panel" | "updates" | "router" | "nodes" | "security" | "data"

export interface SectionDef {
    id: SectionId
    title: string
    icon: LucideIcon
    description: string
}

export const SECTIONS: SectionDef[] = [
    { id: "service", title: "Service", icon: Users, description: "Maintenance, the subscription page and how customers reach you" },
    { id: "telegram", title: "Telegram", icon: Send, description: "The bot, and where admin alerts go" },
    { id: "panel", title: "Panel", icon: Server, description: "Addresses, HTTPS, reverse connections and the outbound proxy" },
    { id: "updates", title: "Updates", icon: CircleArrowUp, description: "This panel's version, and the parts that update with it" },
    { id: "router", title: "Router", icon: Router, description: "Failover, and where lines and VPNs are set" },
    { id: "nodes", title: "Nodes", icon: Cpu, description: "How the panel talks to nodes and watches Xray" },
    { id: "security", title: "Security", icon: Shield, description: "The admin login and how long it lasts" },
    { id: "data", title: "Data", icon: Database, description: "Backups and how long history is kept" },
]

/** Saved values by key. Secrets arrive masked: asterisks, then the last 4 characters. */
export type Values = Record<string, string>

export interface Ctx {
    values: Values
    status?: SettingsStatus
}

export type FieldType = "bool" | "text" | "number" | "select" | "secret" | "textarea" | "multi" | "readonly"

export interface FieldDef {
    /** the setting it edits; readonly rows have none */
    key?: string
    label: string
    type: FieldType
    mono?: boolean
    copy?: boolean
    dir?: "auto"
    unit?: string
    min?: number
    max?: number
    placeholder?: string
    hint?: string | ((ctx: Ctx) => string | undefined)
    onText?: string
    offText?: string
    options?: readonly (readonly [string, string])[]
    /** multi: one bool setting per item */
    items?: readonly (readonly [string, string])[]
    /** secret stored as a hash: it can be replaced but never shown */
    hashed?: boolean
    /** secret that may be removed */
    clearable?: boolean
    /** shown only when this holds, against the draft while editing */
    show?: (v: Values) => boolean
    editOnly?: boolean
    /** readonly rows: the value to show */
    text?: (ctx: Ctx) => string
    /** read view of a keyed value */
    format?: (v: string) => string
    /** set in .env, under this name */
    env?: string
    link?: { label: string; to: string }
    /** a card it points to */
    goto?: string
}

export type Tone = "ok" | "warn" | "danger"

export interface StatusLine {
    tone: Tone | "off"
    text: string
    hint?: string
}

export interface Effect {
    text: string
    danger?: boolean
}

export type CardKind = "fields" | "maintenance" | "https" | "events" | "retention" | "password"
    | "update-panel" | "update-notes" | "update-parts" | "update-history"

export interface CardDef {
    id: string
    section: SectionId
    title: string
    icon: LucideIcon
    description: string
    keywords?: string
    kind?: CardKind
    fields?: FieldDef[]
    /** while this switch is off the card reads as one line */
    master?: { key: string; label: string; off: string }
    status?: (ctx: Ctx) => StatusLine | null
    note?: (ctx: Ctx) => { text: string; goto?: string; warn?: boolean } | null
    effect?: (draft: Values, saved: Values, changed: string[], ctx: Ctx) => Effect | null
    validate?: (draft: Values, saved: Values) => Record<string, string>
    link?: { label: string; to: string }
    /** wording for the confirm a danger effect asks for */
    confirm?: { title: string; label: string }
}

/** Settings that take effect only when the panel restarts. */
export const RESTART_KEYS = new Set([
    "panel_base_path", "acme_enabled", "acme_email", "acme_staging", "tls_cert_file", "tls_key_file", "tls_self_signed",
    "hub_enabled", "hub_port", "metrics_username", "metrics_password",
    "telegram_proxy_enabled", "telegram_proxy_type", "telegram_proxy_host", "telegram_proxy_port",
    "telegram_proxy_username", "telegram_proxy_password",
])

export const on = (v: string | undefined) => v === "true"
export const isSet = (v: string | undefined) => !!v
/** Text of the settings namespace's catalog part, read when it is shown. */
export const L = (key: string, opts?: Record<string, unknown>): string => i18n.t(`settings:catalog.${key}`, opts ?? {}) as string
/** The browser's locale in English, as before; Persian in Farsi. */
export const displayLocale = () => (isFarsi() ? intlLocale() : undefined)

/** "13 Oct, 16:43" in the browser's time zone. */
export function when(iso?: string): string {
    if (!iso) return ""
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ""
    return d.toLocaleString(displayLocale(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })
}

export function day(iso?: string): string {
    if (!iso) return ""
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(displayLocale(), { day: "numeric", month: "short" })
}

/** "8 days", "5 hours" since a moment. */
export function since(iso?: string): string {
    if (!iso) return ""
    const ms = Date.now() - new Date(iso).getTime()
    if (!(ms >= 0)) return ""
    const h = Math.floor(ms / 3_600_000)
    if (h < 1) return L("since.minutes", { count: Math.max(1, Math.floor(ms / 60_000)) })
    if (h < 48) return L("since.hours", { count: h })
    return L("since.days", { count: Math.floor(h / 24) })
}

const URL_RE = /^https?:\/\/[^\s/]+/i
const urlError = (v: string) => (v && !URL_RE.test(v) ? L("errors.url") : "")

export const EVENTS: { group: string; items: readonly (readonly [string, string])[] }[] = [
    { group: "Servers", items: [["node_online", "Server online"], ["node_offline", "Server offline"], ["node_created", "Server created"], ["node_deleted", "Server deleted"]] },
    { group: "Xray", items: [["xray_down", "Xray down"], ["xray_up", "Xray recovered"], ["xray_crash_loop", "Crash loop"]] },
    { group: "Subscriptions", items: [["subscription_created", "Subscription created"], ["subscription_renewed", "Renewed"], ["subscription_cancelled", "Cancelled"], ["subscription_expired", "Expired"]] },
    { group: "Panel", items: [["panel_update_available", "Update available"], ["panel_updated", "Updated or rolled back"], ["panel_update_failed", "Update failed"], ["panel_update_skipped", "Scheduled update skipped"]] },
    { group: "Other", items: [["user_registered", "User registered"], ["system_alert", "System alert"], ["chat_new_message", "New chat message"]] },
]

export type Channel = "telegram" | "discord" | "webhook"
export const CHANNEL_LABEL: Record<Channel, string> = { telegram: "Telegram", discord: "Discord", webhook: "Webhook" }
/** Channels that can deliver: Telegram always, the others once they have a URL. */
export const liveChannels = (v: Values): Channel[] =>
    ["telegram" as const, ...(isSet(v.notification_discord_webhook_url) ? ["discord" as const] : []), ...(isSet(v.notification_webhook_url) ? ["webhook" as const] : [])]
export const eventKey = (ch: Channel, ev: string) => `notification_${ch}_${ev}`

/** Datasets on the Retention card, in the order shown. */
export const RETENTION: { group: string; rows: readonly (readonly [string, string])[] }[] = [
    { group: "Node metrics", rows: [
        ["retention_starlink_stats_days", "Starlink stats"],
        ["retention_node_stats_days", "Node stats"],
        ["retention_online_users_history_days", "Online users"],
        ["retention_access_log_days", "Access log"],
        ["retention_starlink_events_days", "Starlink events"],
        ["retention_node_uptime_events_days", "Node uptime events"],
        ["retention_node_daily_uptime_days", "Node daily uptime"],
        ["retention_node_daily_traffic_days", "Node daily traffic"],
    ] },
    { group: "Subscriptions", rows: [
        ["retention_ip_days", "Subscription IPs"],
        ["retention_user_daily_usage_days", "User daily usage"],
        ["retention_subscription_daily_usage_days", "Subscription daily usage"],
    ] },
    { group: "Operational", rows: [
        ["retention_provisioning_tasks_days", "Provisioning tasks"],
        ["retention_alert_events_days", "Alert events"],
        ["retention_audit_logs_days", "Audit log"],
        ["retention_chat_messages_days", "Chat messages"],
        ["retention_notification_logs_days", "Notification log"],
        ["retention_hub_lifecycle_events_days", "Panel runs"],
    ] },
]

function backupStatus(ctx: Ctx): StatusLine | null {
    const b = ctx.status?.backup
    const r = b?.result
    if (r) {
        const at = when(r.at)
        const size = r.size_bytes ? formatBytes(r.size_bytes) : ""
        if (r.ok && r.sent) return { tone: "ok", text: size ? L("backup.sentSize", { at, size }) : L("backup.sent", { at }) }
        if (r.sent) return { tone: "warn", text: L("backup.sentSome", { at }), hint: r.reason }
        if (r.reason === "too_big") return { tone: "warn", text: L("backup.tooBig", { at, size }), hint: L("backup.tooBigHint") }
        if (r.reason === "bot_off") return { tone: "warn", text: L("backup.botOff", { at }), hint: L("backup.dumpStays") }
        return { tone: "danger", text: L("backup.failed", { at }), hint: r.reason }
    }
    if (b?.last_run_at) return { tone: "off", text: L("backup.lastRun", { at: when(b.last_run_at) }) }
    return null
}

function httpsStatus(ctx: Ctx): StatusLine | null {
    const h = ctx.status?.https
    if (!h) return null
    if (h.mode === "plain") return { tone: h.error ? "danger" : "off", text: h.error ? L("https.plainError") : L("https.plain"), hint: h.error ?? L("https.plainHint") }
    const c = h.cert
    if (!c) return { tone: "off", text: h.mode === "acme" ? L("https.acme") : h.mode === "self-signed" ? L("https.selfSigned") : L("https.files") }
    const left = c.days_left
    const what = h.mode === "self-signed" ? L("https.whatSelfSigned") : c.issuer || L("https.whatCert")
    const expiry = left < 0 ? L("https.expired") : L("https.inDays", { count: left })
    const text = L("https.serving", { what, date: day(c.not_after), expiry })
    if (h.on_disk) return { tone: "warn", text, hint: L("https.onDisk", { date: day(h.on_disk.not_after) }) }
    return {
        tone: left < 14 ? "warn" : "ok",
        text,
        hint: h.mode === "files" ? L("https.hintFiles")
            : h.mode === "self-signed" ? L("https.hintSelfSigned")
            : L("https.hintAcme"),
    }
}

export const CARDS: CardDef[] = [
    // ---------- Service ----------
    {
        id: "maintenance", section: "service", title: "Maintenance", icon: Wrench, kind: "maintenance",
        description: "Pauses changes from the bot and subscription pages for everyone but admins.", keywords: "maintenance notice broadcast pause",
        master: { key: "maintenance_mode_enabled", label: "Maintenance", off: "Customers can make changes as usual." },
        fields: [
            { key: "maintenance_mode_enabled", label: "Maintenance", type: "bool" },
            { key: "maintenance_mode_message", label: "Notice", type: "textarea", dir: "auto", placeholder: "Empty uses the default translated notice", show: v => on(v.maintenance_mode_enabled) },
        ],
        status: ({ values, status }) => on(values.maintenance_mode_enabled)
            ? { tone: "warn", text: status?.maintenance.since ? L("cards.maintenance.onSince", { at: when(status.maintenance.since) }) : L("cards.maintenance.on"), hint: L("cards.maintenance.onHint") }
            : null,
    },
    {
        id: "subscription-page", section: "service", title: "Subscription page", icon: Globe,
        description: "The web page behind each subscription link.", keywords: "panel password",
        fields: [
            { key: "sub_panel_auth_enabled", label: "Password", type: "bool", onText: "Required", offText: "Not required" },
            { key: "sub_panel_password", label: "Default password", type: "secret", hashed: true, show: v => on(v.sub_panel_auth_enabled) },
        ],
        validate: (d, s): Record<string, string> => on(d.sub_panel_auth_enabled) && !d.sub_panel_password && !s.sub_panel_password ? { sub_panel_password: L("cards.subscription-page.needPassword") } : {},
        effect: (d, s) => on(d.sub_panel_auth_enabled) && !on(s.sub_panel_auth_enabled)
            ? { text: L("cards.subscription-page.effectOn") }
            : { text: L("cards.subscription-page.effect") },
    },
    {
        id: "support-chat", section: "service", title: "Support & chat", icon: Headphones,
        description: "How customers reach you.", keywords: "contact support chat",
        fields: [
            { key: "support_contact", label: "Support contact", type: "text", hint: "Shown in the bot's Support message" },
            { key: "chat_enabled", label: "Chat", type: "bool", hint: "Customers can message you from their subscription page" },
        ],
        effect: () => ({ text: L("effects.rightAway") }),
    },

    // ---------- Telegram & alerts ----------
    {
        id: "bot", section: "telegram", title: "Bot", icon: Send,
        description: "The customer and admin bot.", keywords: "telegram token proxy",
        confirm: { title: "Stop the bot answering?", label: "Stop answering" },
        status: ({ status }) => {
            const b = status?.bot
            if (!b) return null
            if (b.state === "running") return { tone: "ok", text: L("cards.bot.running", { username: b.username }), hint: b.since ? L("cards.bot.upSince", { at: when(b.since) }) : undefined }
            if (b.state === "rejected") return { tone: "danger", text: L("cards.bot.rejected"), hint: L("cards.bot.rejectedHint") }
            if (b.state === "starting") return { tone: "warn", text: L("cards.bot.starting"), hint: b.error }
            return { tone: "off", text: L("cards.bot.off"), hint: "TELEGRAM_ENABLED=false" }
        },
        fields: [
            { key: "telegram_bot_enabled", label: "Answering", type: "bool", offText: "Off · the bot ignores every message" },
            {
                label: "Traffic", type: "readonly", goto: "outbound-proxy",
                text: ({ status }) => status?.bot.route === "outbound_proxy" ? L("cards.bot.viaProxy") : status?.bot.route === "legacy_proxy" ? L("cards.bot.via", { proxy: status.bot.legacy }) : L("cards.bot.direct"),
            },
            { label: "Token", type: "readonly", env: "TELEGRAM_BOT_TOKEN", text: ({ status }) => (status?.bot.token_set === false ? L("notSet") : "••••••••") },
            // the legacy proxy only applies while no outbound proxy is set
            { key: "telegram_proxy_enabled", label: "Legacy proxy", type: "bool", show: v => !v.outbound_proxy_url },
            { key: "telegram_proxy_host", label: "Proxy host", type: "text", mono: true, show: v => !v.outbound_proxy_url && on(v.telegram_proxy_enabled) },
            { key: "telegram_proxy_port", label: "Proxy port", type: "number", mono: true, min: 1, max: 65535, show: v => !v.outbound_proxy_url && on(v.telegram_proxy_enabled) },
            { key: "telegram_proxy_username", label: "Proxy user", type: "secret", clearable: true, show: v => !v.outbound_proxy_url && on(v.telegram_proxy_enabled) },
            { key: "telegram_proxy_password", label: "Proxy password", type: "secret", clearable: true, show: v => !v.outbound_proxy_url && on(v.telegram_proxy_enabled) },
        ],
        effect: (d, s, changed) => {
            if (!on(d.telegram_bot_enabled) && on(s.telegram_bot_enabled)) return { danger: true, text: L("cards.bot.effectStop") }
            if (changed.some(k => RESTART_KEYS.has(k))) return { text: L("cards.bot.effectProxy") }
            return { text: L("cards.bot.effect") }
        },
    },
    {
        id: "alert-channels", section: "telegram", title: "Alert channels", icon: Bell,
        description: "Where admin alerts go.", keywords: "notification discord webhook",
        fields: [
            { label: "Telegram", type: "readonly", env: "ADMIN_IDS", text: ({ status }) => status ? L("cards.alert-channels.adminsChats", { count: status.admin.chats }) : L("cards.alert-channels.admins") },
            { key: "notification_discord_webhook_url", label: "Discord", type: "secret", clearable: true, placeholder: "https://discord.com/api/webhooks/…" },
            { key: "notification_webhook_url", label: "Webhook", type: "secret", clearable: true, placeholder: "https://" },
            { key: "notification_webhook_secret", label: "Signing secret", type: "secret", clearable: true, placeholder: "Signs each delivery with HMAC-SHA256", show: v => isSet(v.notification_webhook_url) },
        ],
        effect: () => ({ text: L("cards.alert-channels.effect") }),
    },
    {
        id: "alert-events", section: "telegram", title: "Alert events", icon: BellRing, kind: "events",
        description: "Which events send an alert.", keywords: "notification events alerts " + EVENTS.flatMap(g => g.items.map(i => i[1])).join(" "),
        effect: () => ({ text: L("cards.alert-events.effect") }),
    },

    // ---------- Panel ----------
    {
        id: "urls", section: "panel", title: "URLs & endpoints", icon: Link2,
        description: "Where the panel is reached.", keywords: "base url domain address path port agent hub",
        fields: [
            { key: "app_base_url", label: "Base URL", type: "text", mono: true, hint: "In subscription links and deploy scripts" },
            { key: "agent_hub_url", label: "Address for nodes", type: "text", mono: true, placeholder: "Empty uses the base URL", hint: "Remote nodes reach the panel here. Set it when the base URL is a LAN address; one-line installs need an https:// address." },
            { key: "sub_panel_url", label: "Subscription page", type: "text", mono: true },
            { key: "panel_base_path", label: "Panel path", type: "text", mono: true },
            { label: "API port", type: "readonly", mono: true, env: "APP_PORT", text: ({ status }) => (status ? String(status.hub.port) : "") },
        ],
        validate: d => {
            const e: Record<string, string> = {}
            if (urlError(d.app_base_url)) e.app_base_url = urlError(d.app_base_url)
            if (urlError(d.sub_panel_url)) e.sub_panel_url = urlError(d.sub_panel_url)
            if (d.panel_base_path && !d.panel_base_path.startsWith("/")) e.panel_base_path = L("cards.urls.slash")
            return e
        },
        effect: (_d, _s, changed) => changed.includes("panel_base_path")
            ? { text: L("cards.urls.effectPath") }
            : { text: L("cards.urls.effect") },
    },
    {
        id: "https", section: "panel", title: "HTTPS", icon: Lock, kind: "https",
        description: "How the panel serves TLS.", keywords: "tls ssl certificate lets encrypt acme self-signed fingerprint",
        status: httpsStatus,
        effect: () => ({ text: L("effects.restart") }),
    },
    {
        id: "reverse-hub", section: "panel", title: "Reverse connections", icon: Network,
        description: "Lets nodes behind NAT dial in.", keywords: "grpc reverse nat port hub",
        status: ({ status, values }) => {
            const r = status?.reverse_hub
            if (!r) return null
            if (r.listening) return { tone: "ok", text: L("cards.reverse-hub.listening", { port: String(r.port), count: r.connected }) }
            if (on(values.hub_enabled)) return { tone: "warn", text: L("cards.reverse-hub.notListening"), hint: L("cards.reverse-hub.notListeningHint") }
            return null
        },
        master: { key: "hub_enabled", label: "Reverse connections", off: "Nodes are reached directly only." },
        fields: [
            { key: "hub_enabled", label: "Reverse connections", type: "bool" },
            { key: "hub_port", label: "Port", type: "number", mono: true, min: 1, max: 65535, show: v => on(v.hub_enabled) },
        ],
        effect: () => ({ text: L("cards.reverse-hub.effect") }),
    },
    {
        id: "outbound-proxy", section: "panel", title: "Outbound proxy", icon: Route,
        description: "A SOCKS5 proxy for the panel's own outgoing traffic.", keywords: "socks socks5 proxy",
        fields: [
            { key: "outbound_proxy_url", label: "Proxy URL", type: "secret", clearable: true, placeholder: "socks5h://user:pass@host:1080" },
            {
                label: "Used for", type: "multi", items: [
                    ["proxy_use_telegram", "Telegram"], ["proxy_use_geofiles", "Geo files"], ["proxy_use_xray_binary", "Xray downloads"],
                    ["proxy_use_core_binaries", "Tunnel downloads"], ["proxy_use_geoip", "GeoIP lookups"], ["proxy_use_github_api", "GitHub API"],
                    ["proxy_use_webhooks", "Webhooks"], ["proxy_use_acme", "Let's Encrypt"], ["proxy_use_panel_update", "Panel updates"],
                ],
            },
        ],
        note: ({ values }) => !values.outbound_proxy_url && Object.keys(values).some(k => k.startsWith("proxy_use_") && k !== "proxy_use_wizard" && on(values[k]))
            ? { text: L("cards.outbound-proxy.noUrl"), warn: true }
            : null,
        effect: (d, s, changed, ctx) => {
            const newRoute = changed.includes("outbound_proxy_url") && !s.outbound_proxy_url && on(d.proxy_use_telegram) && ctx.status?.bot.route !== "outbound_proxy"
            return { text: newRoute ? L("cards.outbound-proxy.effectBot") : L("cards.outbound-proxy.effect") }
        },
    },
    {
        id: "logging", section: "panel", title: "Logging & metrics", icon: Activity,
        description: "What the panel writes down and exposes.", keywords: "log level prometheus metrics",
        fields: [
            { key: "log_level", label: "Log level", type: "select", options: [["debug", "Debug"], ["info", "Info"], ["warn", "Warn"], ["error", "Error"]] },
            { key: "metrics_enabled", label: "Prometheus", type: "bool", hint: () => L("cards.logging.served") },
            { key: "metrics_username", label: "Metrics user", type: "text", placeholder: "Empty = this machine only", show: v => on(v.metrics_enabled) },
            { key: "metrics_password", label: "Metrics password", type: "secret", clearable: true, show: v => on(v.metrics_enabled) },
        ],
        effect: (_d, _s, changed) => changed.some(k => RESTART_KEYS.has(k))
            ? { text: L("cards.logging.effectRestart") }
            : { text: L("effects.rightAway") },
    },

    // ---------- Updates ----------
    {
        id: "update-panel", section: "updates", title: "Panel version", icon: CloudDownload, kind: "update-panel",
        description: "Looks for new releases every 6 hours",
        keywords: "update upgrade version release check roll back rollback upload offline bundle schedule",
    },
    {
        id: "update-notes", section: "updates", title: "What's new", icon: FileText, kind: "update-notes",
        description: "From the signed release", keywords: "release notes changelog",
    },
    {
        id: "update-parts", section: "updates", title: "Other parts", icon: Package, kind: "update-parts",
        description: "Updated from their own pages", keywords: "node agents xray geofiles tested",
    },
    {
        id: "update-settings", section: "updates", title: "Update settings", icon: SlidersHorizontal,
        description: "How the panel looks for releases", keywords: "update check channel beta stable prerelease mirror ghproxy",
        fields: [
            { key: "update_check_enabled", label: "Check automatically", type: "bool", hint: "Every 6 hours. Check now always works." },
            {
                key: "update_channel", label: "Channel", type: "select", options: [["stable", "Stable"], ["beta", "Beta · includes prereleases"]],
                hint: "Beta also offers prereleases such as v1.2.0-rc.1. Turning it off never goes back a version.",
            },
            { key: "update_mirror_url", label: "Mirror", type: "text", mono: true, placeholder: "https://ghproxy.example", hint: "A GitHub URL prefix, tried when github.com and the proxy fail." },
            { label: "Download route", type: "readonly", text: ({ values }) => updateRoute(values), goto: "outbound-proxy" },
        ],
        validate: d => {
            const e: Record<string, string> = {}
            const bad = urlError(d.update_mirror_url ?? "")
            if (bad) e.update_mirror_url = bad
            return e
        },
        effect: () => ({ text: L("cards.update-settings.effect") }),
    },
    {
        id: "update-history", section: "updates", title: "History", icon: History, kind: "update-history",
        description: "Updates on this server", keywords: "updated rolled back failed",
    },

    // ---------- Router ----------
    {
        id: "failover", section: "router", title: "Failover", icon: Split,
        description: "What happens to domestic traffic when the domestic line is down.", keywords: "failover domestic vpn isp backup",
        fields: [
            { key: "router_failover_domestic_to_vpn", label: "Domestic over the VPN", type: "bool", onText: "While the domestic line is down", offText: "Never", hint: "Turn off if your domestic services refuse foreign addresses." },
        ],
        effect: (d, s) => !on(d.router_failover_domestic_to_vpn) && on(s.router_failover_domestic_to_vpn)
            ? { text: L("cards.failover.effectOff") }
            : { text: L("cards.failover.effect") },
    },
    {
        // A row of its own in router-settings.tsx. Here only for the search.
        id: "panel-login", section: "router", title: "Panel login", icon: Lock,
        description: "Whether the panel opens only from home, or from anywhere.", keywords: "login home only outside internet access subscription links",
    },

    // ---------- Nodes ----------
    {
        id: "node-connectivity", section: "nodes", title: "Node connectivity", icon: Radio,
        description: "When a node counts as offline.", keywords: "offline debounce outage",
        fields: [{ key: "node_offline_debounce_sec", label: "Offline after", type: "number", unit: "seconds of failures", min: 0, hint: "Absorbs flapping links. The outage is recorded from when it started." }],
        effect: () => ({ text: L("cards.node-connectivity.effect") }),
    },
    {
        id: "agent-certificates", section: "nodes", title: "Agent certificates", icon: KeyRound,
        description: "The certificates nodes use to talk to the panel.", keywords: "rotate certificate mtls strict",
        master: { key: "agent_cert_auto_rotate", label: "Auto-rotate", off: "Certificates are rotated by hand on Certificates." },
        fields: [
            { key: "agent_cert_auto_rotate", label: "Auto-rotate", type: "bool" },
            { key: "agent_cert_rotate_days", label: "Rotate at", type: "number", unit: "days left", min: 7, max: 90, show: v => on(v.agent_cert_auto_rotate) },
            { label: "Strict mode", type: "readonly", text: () => L("cards.agent-certificates.setOnCerts"), link: { label: "Open", to: "/certificates" } },
        ],
        effect: () => ({ text: L("cards.agent-certificates.effect") }),
    },
    {
        id: "utls", section: "nodes", title: "uTLS", icon: Fingerprint,
        description: "Makes agent connections look like a browser.", keywords: "fingerprint sni tls camouflage",
        master: { key: "utls_enabled", label: "uTLS", off: "Agent connections use Go's own TLS fingerprint." },
        fields: [
            { key: "utls_enabled", label: "uTLS", type: "bool" },
            { key: "utls_fingerprint", label: "Fingerprint", type: "select", show: v => on(v.utls_enabled), options: [["chrome", "Chrome"], ["firefox", "Firefox"], ["safari", "Safari"], ["edge", "Edge"], ["ios", "iOS"], ["android", "Android"], ["random", "Random"]] },
            { key: "utls_sni_override", label: "SNI", type: "text", mono: true, show: v => on(v.utls_enabled) },
        ],
        effect: () => ({ text: L("cards.utls.effect") }),
    },
    {
        id: "xray-monitoring", section: "nodes", title: "Xray monitoring", icon: LifeBuoy,
        description: "What happens when Xray keeps crashing.", keywords: "crash loop auto disable cooldown",
        fields: [
            { key: "xray_crash_loop_threshold", label: "Crash loop at", type: "number", unit: "crashes", min: 1 },
            { key: "xray_stability_period", label: "Counter resets", type: "number", unit: "minutes stable", min: 1 },
            { key: "xray_crash_loop_cooldown", label: "Alert cooldown", type: "number", unit: "minutes", min: 1 },
            { key: "xray_auto_disable_enabled", label: "Auto-disable", type: "bool" },
            { key: "xray_auto_disable_max_failures", label: "Disable after", type: "number", unit: "failures", min: 1, show: v => on(v.xray_auto_disable_enabled) },
        ],
        effect: () => ({ text: L("cards.xray-monitoring.effect") }),
    },

    // ---------- Security ----------
    {
        id: "panel-password", section: "security", title: "Panel password", icon: Lock, kind: "password",
        description: "The admin login.", keywords: "password login admin username",
    },
    {
        id: "sessions", section: "security", title: "Sessions", icon: Clock,
        description: "How long a sign-in lasts.", keywords: "jwt token expiry session",
        fields: [
            { key: "jwt_access_expiry", label: "Access token", type: "number", unit: "minutes", min: 1 },
            { key: "jwt_refresh_expiry", label: "Stay signed in", type: "number", unit: "hours", min: 1, format: v => (Number(v) >= 48 && Number(v) % 24 === 0 ? L("cards.sessions.daysHours", { count: Number(v) / 24, hours: Number(v) }) : L("cards.sessions.hours", { count: Number(v) })) },
        ],
        effect: () => ({ text: L("cards.sessions.effect") }),
    },

    // ---------- Data ----------
    {
        id: "backups", section: "data", title: "Backups", icon: Archive,
        description: "Encrypted database backups, sent on Telegram.", keywords: "backup passphrase dump",
        status: backupStatus,
        link: { label: "Open backups", to: "/backup" },
        master: { key: "backup_enabled", label: "Scheduled", off: "Backups run only when you start one." },
        fields: [
            { key: "backup_enabled", label: "Scheduled", type: "bool" },
            { key: "backup_interval_hours", label: "Every", type: "number", unit: "hours", min: 1, show: v => on(v.backup_enabled) },
            { key: "backup_retention_count", label: "Keep", type: "number", unit: "local copies", min: 0, hint: "0 keeps every copy", show: v => on(v.backup_enabled) },
            { key: "backup_chat_id", label: "Send to", type: "text", mono: true, placeholder: "Empty sends to the admins", format: v => v || L("cards.backups.toAdmins"), show: v => on(v.backup_enabled) },
            { key: "backup_passphrase", label: "Passphrase", type: "secret", show: v => on(v.backup_enabled) },
        ],
        validate: (d, s): Record<string, string> => on(d.backup_enabled) && !d.backup_passphrase && !s.backup_passphrase ? { backup_passphrase: L("cards.backups.needPassphrase") } : {},
        effect: () => ({ text: L("cards.backups.effect") }),
    },
    {
        id: "retention", section: "data", title: "Retention", icon: History, kind: "retention",
        description: "How long each kind of history is kept.", keywords: "retention cleanup history delete " + RETENTION.flatMap(g => g.rows.map(r => r[1])).join(" "),
        effect: () => ({ text: L("cards.retention.effect") }),
    },
    {
        id: "access-history", section: "data", title: "Access history", icon: FileClock,
        description: "How agents summarise access logs.", keywords: "access log domains grace caps",
        fields: [
            { key: "access_log_grace_minutes", label: "Grace window", type: "number", unit: "minutes", min: 0, max: 1440, hint: "How long agents hold a finished hour before sending it" },
            { key: "access_log_max_domains_per_hour", label: "Domains", type: "number", unit: "per hour", min: 1, max: 500 },
            { key: "access_log_max_rejected_domains_per_hour", label: "Rejected domains", type: "number", unit: "per hour", min: 1, max: 500 },
            { key: "access_log_max_source_ips_per_hour", label: "Source IPs", type: "number", unit: "per hour", min: 1, max: 500 },
        ],
        effect: () => ({ text: L("cards.access-history.effect") }),
    },
]

export const cardsIn = (section: SectionId) => CARDS.filter(c => c.section === section)
export const cardById = (id: string) => CARDS.find(c => c.id === id)

/** A VPN server has no router to set. */
export const sectionsFor = (role: PanelRole) => SECTIONS.filter(s => role === "router" || s.id !== "router")

export type EasyRow = "address" | "password" | "bot" | "alerts" | "updates"

/** The cards Easy shows, and the row each one is behind. The rest is Advanced. */
export const EASY_CARDS: Record<string, EasyRow | undefined> = {
    urls: "address", https: "address", "panel-password": "password", bot: "bot", "update-panel": "updates",
}

/** How many settings Easy leaves out. */
export function hiddenSettings(role: PanelRole, values: Values): number {
    const sections = new Set(sectionsFor(role).map(s => s.id))
    return new Set(CARDS.filter(c => sections.has(c.section) && !EASY_CARDS[c.id]).flatMap(c => cardKeys(c, values))).size
}

/** Every key a card saves. */
export function cardKeys(card: CardDef, values?: Values): string[] {
    if (card.kind === "events") return liveChannels(values ?? {}).flatMap(ch => EVENTS.flatMap(g => g.items.map(([ev]) => eventKey(ch, ev))))
    if (card.kind === "retention") return RETENTION.flatMap(g => g.rows.map(r => r[0]))
    if (card.kind === "https") return ["acme_enabled", "acme_email", "acme_staging", "tls_cert_file", "tls_key_file", "tls_self_signed"]
    const keys: string[] = []
    for (const f of card.fields ?? []) {
        if (f.key) keys.push(f.key)
        if (f.items) keys.push(...f.items.map(i => i[0]))
    }
    return keys
}

export function cardForKey(key: string): CardDef | undefined {
    return CARDS.find(c => cardKeys(c).includes(key))
}

/** Cards holding a saved, restart-only change the panel hasn't picked up. */
export function pendingCards(status?: SettingsStatus): CardDef[] {
    const out: CardDef[] = []
    for (const key of status?.restart_pending ?? []) {
        const c = cardForKey(key)
        if (c && !out.includes(c)) out.push(c)
    }
    return out
}

/** What a section needs from you, in a few words, or nothing. */
export function sectionNote(id: SectionId, ctx: Ctx): string | undefined {
    const s = ctx.status
    if (id === "panel") {
        const pending = pendingCards(s).filter(c => c.section === "panel")
        if (pending.length) return L("notes.restartPending", { cards: pending.map(c => c.title).join(L("listSep")) })
        if (s?.https.on_disk) return L("notes.renewedWaits")
        if (s?.https.cert && s.https.cert.days_left < 14) return L("notes.certExpires", { count: Math.max(0, s.https.cert.days_left) })
    }
    if (id === "data") {
        const r = s?.backup.result
        if (r && !r.ok) return r.sent ? L("notes.backupSome") : r.reason === "too_big" || r.reason === "bot_off" ? L("notes.backupNotSent") : L("notes.backupFailed")
    }
    if (id === "telegram" && s && (s.bot.state === "rejected" || s.bot.state === "starting")) return L("notes.botDown")
    if (id === "service" && on(ctx.values.maintenance_mode_enabled)) return L("notes.maintenanceOn")
    if (id === "updates" && s?.hub.update?.available) return L("notes.updateAvailable", { version: s.hub.update.version })
    const elsewhere = pendingCards(s).filter(c => c.section === id)
    if (elsewhere.length) return L("notes.restartPending", { cards: elsewhere.map(c => c.title).join(L("listSep")) })
    return undefined
}

/** How the update check and download get out, in order. */
export function updateRoute(v: Values): string {
    const parts = ["github.com"]
    if (on(v.proxy_use_panel_update)) parts.push(L("route.proxy"))
    if (v.update_mirror_url) parts.push(L("route.mirror"))
    return parts.join(L("route.then"))
}

/** The tail a masked secret keeps, or "" when unset. */
export function secretTail(v: string | undefined): string {
    if (!v) return ""
    return v.replace(/^\*+/, "").slice(-4)
}

/** Lowercase text search over a card: its name, rows and keywords. */
export function cardHaystack(card: CardDef): string {
    const parts = [card.title, card.description, card.keywords ?? ""]
    for (const f of card.fields ?? []) {
        parts.push(f.label, typeof f.hint === "string" ? f.hint : "")
        if (f.items) parts.push(...f.items.map(i => i[1]))
        if (f.options) parts.push(...f.options.map(o => o[1]))
    }
    return parts.join(" ").toLowerCase()
}

// ---------- translation ----------
// The tables above are written in English. Their visible words are swapped for
// getters that read the current language, so every reader (this page and
// the ⌘K palette) gets them translated when it shows them.

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+(.)?/g, (_, c?: string) => (c ? c.toUpperCase() : ""))

function lazy<T extends object>(obj: T, prop: keyof T & string, key: string) {
    Object.defineProperty(obj, prop, { get: () => L(key), enumerable: true, configurable: true })
}

/** A [value, label] pair: its label. */
function lazyLabel(pair: readonly [string, string], key: string) {
    Object.defineProperty(pair, 1, { get: () => L(key), enumerable: true, configurable: true })
}

function localize() {
    for (const s of SECTIONS) {
        lazy(s, "title", `sections.${s.id}.title`)
        lazy(s, "description", `sections.${s.id}.description`)
    }
    for (const c of CARDS) {
        const k = `cards.${c.id}`
        lazy(c, "title", `${k}.title`)
        lazy(c, "description", `${k}.description`)
        if (c.master) { lazy(c.master, "label", `${k}.master.label`); lazy(c.master, "off", `${k}.master.off`) }
        if (c.confirm) { lazy(c.confirm, "title", `${k}.confirm.title`); lazy(c.confirm, "label", `${k}.confirm.label`) }
        if (c.link) lazy(c.link, "label", `${k}.link`)
        for (const f of c.fields ?? []) {
            const fk = `${k}.fields.${f.key ?? slug(f.label)}`
            for (const p of ["label", "placeholder", "onText", "offText", "unit"] as const) if (typeof f[p] === "string") lazy(f, p, `${fk}.${p}`)
            if (typeof f.hint === "string") lazy(f, "hint", `${fk}.hint`)
            if (f.link) lazy(f.link, "label", `${fk}.link`)
            for (const o of f.options ?? []) lazyLabel(o, `${fk}.options.${o[0]}`)
            for (const i of f.items ?? []) lazyLabel(i, `${fk}.items.${i[0]}`)
        }
    }
    for (const g of EVENTS) {
        lazy(g, "group", `events.groups.${slug(g.group)}`)
        for (const i of g.items) lazyLabel(i, `events.items.${i[0]}`)
    }
    for (const g of RETENTION) {
        lazy(g, "group", `retention.groups.${slug(g.group)}`)
        for (const r of g.rows) lazyLabel(r, `retention.rows.${r[0]}`)
    }
    lazy(CHANNEL_LABEL, "telegram", "channels.telegram")
    lazy(CHANNEL_LABEL, "webhook", "channels.webhook")
}

localize()
