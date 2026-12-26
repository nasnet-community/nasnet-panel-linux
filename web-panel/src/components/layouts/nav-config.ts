import {
    Activity, Archive, Bell, Cable, ClipboardList, History, House, KeyRound, Link as LinkIcon, Network,
    ScrollText, Server, Settings, Shield, ShieldCheck, Signpost, Smartphone, Users, Waypoints, Wifi, type LucideIcon,
} from "lucide-react"
import i18n from "@/i18n"
import type { PanelMode, PanelRole } from "@/lib/types/setup"

export type NavBadgeKey = "settings"

export interface NavItem {
    label: string
    /** Translation key under layout:nav; the label is the English fallback. */
    key?: string
    /** Translation key under common:palette.pages, for pages only the palette lists. */
    paletteKey?: string
    href: string
    icon: LucideIcon
    badgeKey?: NavBadgeKey
    /** Other route prefixes that count as this item. */
    also?: string[]
}

export const DASHBOARD: NavItem = { label: "Dashboard", key: "dashboard", href: "/dashboard", icon: House }
const WAN: NavItem = { label: "WAN", key: "wan", href: "/wan", icon: Cable }
const LAN: NavItem = { label: "LAN", key: "lan", href: "/lan", icon: Network }
const DNS: NavItem = { label: "DNS", key: "dns", href: "/dns", icon: Signpost }
const WIFI: NavItem = { label: "WIFI", key: "wifi", href: "/wifi", icon: Wifi }
// For people away from home. Not SERVER, which is this machine when it isn't a router.
const VPN_SERVER: NavItem = { label: "VPN server", key: "vpnServer", href: "/vpn-server", icon: Smartphone }
const SUBSCRIPTIONS: NavItem = { label: "Subscriptions", key: "subscriptions", href: "/subscriptions", icon: KeyRound }
const SERVER: NavItem = { label: "Server", key: "server", href: "/server", icon: Server }
const NODES: NavItem = { label: "Nodes", key: "nodes", href: "/nodes", icon: Server }
const HOSTS: NavItem = { label: "Hosts", key: "hosts", href: "/hosts", icon: LinkIcon }
const CERTIFICATES: NavItem = { label: "Certificates", key: "certificates", href: "/certificates", icon: ShieldCheck, also: ["/domains"] }
const LOGS: NavItem = { label: "Logs", key: "logs", href: "/access-logs", icon: ScrollText, also: ["/logs", "/access-history", "/audit"] }
// No tab: a link under Settings, Router, and the search.
const FLOW: NavItem = { label: "Traffic flow", key: "flow", href: "/router/flow", icon: Waypoints, also: ["/network/flow"] }

const TABS: Record<PanelRole, Record<PanelMode, NavItem[]>> = {
    router: {
        easy: [DASHBOARD, WAN, LAN, WIFI, VPN_SERVER],
        advanced: [DASHBOARD, WAN, LAN, DNS, WIFI, VPN_SERVER, SUBSCRIPTIONS, NODES, HOSTS, CERTIFICATES, LOGS],
    },
    server: {
        easy: [DASHBOARD, SUBSCRIPTIONS, SERVER],
        advanced: [DASHBOARD, SUBSCRIPTIONS, NODES, HOSTS, CERTIFICATES, LOGS],
    },
}

// The pages Easy leaves out. They still open there, with a line on top.
const ADVANCED_PAGES: Record<PanelRole, NavItem[]> = {
    router: [DNS, SUBSCRIPTIONS, NODES, HOSTS, CERTIFICATES, LOGS, FLOW],
    server: [NODES, HOSTS, CERTIFICATES, LOGS, FLOW],
}

/** The tabs, in order. The VPN server has one only once it is set up. */
export function navFor(role: PanelRole, mode: PanelMode, vpnServer = false): NavItem[] {
    return vpnServer ? TABS[role][mode] : TABS[role][mode].filter((item) => item !== VPN_SERVER)
}

/** The Advanced page an address belongs to, if it is one. */
export function advancedPage(role: PanelRole, href: string): NavItem | undefined {
    const pathname = href.split(/[?#]/)[0]
    // The built-in node, unless it's the VPN server's own Easy page.
    if (pathname === "/server" && (role === "router" || href !== pathname)) return NODES
    // Easy has the short list; a section by its own address is the full one.
    if (pathname.startsWith("/settings/")) return SETTINGS_ITEM
    return ADVANCED_PAGES[role].find((item) => isItemActive(item, pathname))
}

// Tabs on the Logs page.
export const LOG_PAGES: NavItem[] = [
    { label: "Access Logs", key: "accessLogs", href: "/access-logs", icon: Activity },
    { label: "Access History", key: "accessHistory", href: "/access-history", icon: History },
    { label: "Audit Log", key: "auditLog", href: "/audit", icon: ClipboardList },
]

// The bell at the top right, not a tab.
export const ALERTS_ITEM: NavItem = { label: "Alerts", key: "alerts", href: "/alerts", icon: Bell }

// In the account menu, not tabs.
export const USERS_ITEM: NavItem = { label: "Users", key: "users", href: "/users", icon: Users }
export const BACKUP_ITEM: NavItem = { label: "Backup", key: "backup", href: "/backup", icon: Archive }
export const SETTINGS_ITEM: NavItem = { label: "Settings", key: "settings", href: "/settings", icon: Settings, badgeKey: "settings" }

const USER_GROUPS: NavItem[] = [
    { label: "Users: Active", paletteKey: "usersActive", href: "/users?group=active", icon: Users },
    { label: "Users: Ending soon", paletteKey: "usersEnding", href: "/users?group=ending", icon: Users },
    { label: "Users: Lapsed", paletteKey: "usersLapsed", href: "/users?group=lapsed", icon: Users },
    { label: "Users: Never subscribed", paletteKey: "usersNever", href: "/users?group=never", icon: Users },
    { label: "Users: Banned", paletteKey: "usersBanned", href: "/users?group=banned", icon: Users },
]

const MACHINE_PAGES: NavItem[] = [
    { label: "This router: Overview", paletteKey: "serverOverview", href: "/server?tab=overview", icon: Server },
    { label: "This router: Network", paletteKey: "serverNetwork", href: "/server?tab=network", icon: Server },
    { label: "This router: Tunnels", paletteKey: "serverTunnels", href: "/server?tab=tunnels", icon: Server },
    { label: "This router: Starlink", paletteKey: "serverStarlink", href: "/server?tab=starlink", icon: Server },
    { label: "This router: Settings", paletteKey: "serverSettings", href: "/server?tab=settings", icon: Server },
    { label: "This router: Access Logs", paletteKey: "serverAccessLogs", href: "/server?tab=access-logs", icon: Server },
    { label: "This router: Logs", paletteKey: "serverLogs", href: "/server?tab=logs", icon: Server },
    { label: "This router: Terminal", paletteKey: "serverTerminal", href: "/server?tab=terminal", icon: Server },
]

const WAN_VPN: NavItem = { label: "WAN: Starlink Masking VPN Client", paletteKey: "wanVpn", href: "/wan#vpn", icon: Shield }
const PORT_FORWARDS: NavItem = { label: "LAN: Port forwards", paletteKey: "lanForwards", href: "/lan#forwards", icon: Network }

const REST: NavItem[] = [...LOG_PAGES, USERS_ITEM, ...USER_GROUPS, ALERTS_ITEM, SETTINGS_ITEM, BACKUP_ITEM]

const PALETTE_PAGES: Record<PanelRole, NavItem[]> = {
    router: [
        DASHBOARD, WAN, WAN_VPN, LAN, PORT_FORWARDS, DNS, WIFI, VPN_SERVER, SUBSCRIPTIONS, NODES, HOSTS, CERTIFICATES,
        ...REST, FLOW, ...MACHINE_PAGES,
    ],
    server: [DASHBOARD, SUBSCRIPTIONS, NODES, HOSTS, CERTIFICATES, ...REST, ...MACHINE_PAGES],
}

/** Every page the search can open, Advanced ones too. */
export function palettePages(role: PanelRole, mode: PanelMode): NavItem[] {
    const pages = PALETTE_PAGES[role]
    // Only Easy has the short Server page.
    return role === "server" && mode === "easy" ? [...pages.slice(0, 2), SERVER, ...pages.slice(2)] : pages
}

/** The item's label in the current language. */
export function navItemLabel(item: NavItem, role: PanelRole = "router"): string {
    // The machine is "this router" or "this server".
    if (item.paletteKey) return i18n.t(`common:palette.pages.${item.paletteKey}`, { defaultValue: item.label, context: role })
    if (item.key) return i18n.t(`layout:nav.${item.key}`, { defaultValue: item.label })
    return item.label
}

/** What the search matches: the label in both languages and the words people know the page by. */
export function navItemWords(item: NavItem, role: PanelRole): string {
    const key = item.key ?? item.paletteKey
    const more = key ? i18n.t(`common:palette.words.${key}`, { defaultValue: "" }) : ""
    return `${item.label} ${navItemLabel(item, role)} ${more}`.toLowerCase()
}

const GO_KEYS: Record<PanelRole, Record<string, string>> = {
    router: { d: "/dashboard", w: "/wan", l: "/lan", i: "/wifi", v: "/wan#vpn", s: "/subscriptions", n: "/nodes", u: "/users" },
    server: { d: "/dashboard", s: "/subscriptions", n: "/nodes", u: "/users" },
}

/** `g` then the letter jumps to the page, in both modes. */
export function goKeys(role: PanelRole): Record<string, string> {
    return GO_KEYS[role]
}

export function routeMatches(pathname: string, prefix: string): boolean {
    return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

function isItemActive(item: NavItem, pathname: string): boolean {
    return [item.href, ...(item.also ?? [])].some((prefix) => routeMatches(pathname, prefix))
}

/** The item a page belongs to, so a child page marks its parent too. */
export function activeNavHref(items: NavItem[], pathname: string): string | undefined {
    return items.find((item) => isItemActive(item, pathname))?.href
}
