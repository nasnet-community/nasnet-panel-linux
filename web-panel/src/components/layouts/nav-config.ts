import {
    Activity, Archive, Bell, ClipboardList, History, House, KeyRound,
    Link as LinkIcon, Router, ScrollText, Server, Settings, ShieldCheck, Users, Waypoints, type LucideIcon,
} from "lucide-react"
import i18n from "@/i18n"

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
    mobileLabel?: string
    children?: NavItem[]
}

export interface NavSection {
    label?: string
    items: NavItem[]
}

export const NAV_SECTIONS: NavSection[] = [
    {
        items: [{ label: "Dashboard", key: "dashboard", href: "/dashboard", icon: House, mobileLabel: "Home" }],
    },
    {
        label: "Customers",
        items: [
            { label: "Subscriptions", key: "subscriptions", href: "/subscriptions", icon: KeyRound, mobileLabel: "Subs" },
        ],
    },
    {
        label: "Infrastructure",
        items: [
            { label: "Router", key: "router", href: "/router", icon: Router, also: ["/network"] },
            { label: "Flow", key: "flow", href: "/router/flow", icon: Waypoints, also: ["/network/flow"] },
            { label: "Nodes", key: "nodes", href: "/nodes", icon: Server, also: ["/server"] },
            { label: "Hosts", key: "hosts", href: "/hosts", icon: LinkIcon },
            { label: "Certificates", key: "certificates", href: "/certificates", icon: ShieldCheck, also: ["/domains"] },
        ],
    },
    {
        items: [
            { label: "Logs", key: "logs", href: "/access-logs", icon: ScrollText, also: ["/logs", "/access-history", "/audit"] },
        ],
    },
]

// Tabs on the Logs page.
export const LOG_PAGES: NavItem[] = [
    { label: "Access Logs", key: "accessLogs", href: "/access-logs", icon: Activity },
    { label: "Access History", key: "accessHistory", href: "/access-history", icon: History },
    { label: "Audit Log", key: "auditLog", href: "/audit", icon: ClipboardList },
]

// The bell at the top right, not a tab.
export const ALERTS_ITEM: NavItem = { label: "Alerts", key: "alerts", href: "/alerts", icon: Bell }

// In the profile dropdown, not a tab.
export const USERS_ITEM: NavItem = { label: "Users", key: "users", href: "/users", icon: Users }

export const SETTINGS_ITEM: NavItem = {
    label: "Settings", key: "settings", href: "/settings", icon: Settings, also: ["/backup"], badgeKey: "settings",
}

// Reached from Settings and ⌘K rather than the sidebar.
const EXTRA_PAGES: NavItem[] = [
    { label: "Database Backup", key: "backup", href: "/backup", icon: Archive },
    { label: "Users: Active", paletteKey: "usersActive", href: "/users?group=active", icon: Users },
    { label: "Users: Ending soon", paletteKey: "usersEnding", href: "/users?group=ending", icon: Users },
    { label: "Users: Lapsed", paletteKey: "usersLapsed", href: "/users?group=lapsed", icon: Users },
    { label: "Users: Never subscribed", paletteKey: "usersNever", href: "/users?group=never", icon: Users },
    { label: "Users: Banned", paletteKey: "usersBanned", href: "/users?group=banned", icon: Users },
    { label: "This router: Overview", paletteKey: "serverOverview", href: "/server?tab=overview", icon: Server },
    { label: "This router: Network", paletteKey: "serverNetwork", href: "/server?tab=network", icon: Server },
    { label: "This router: Tunnels", paletteKey: "serverTunnels", href: "/server?tab=tunnels", icon: Server },
    { label: "This router: Starlink", paletteKey: "serverStarlink", href: "/server?tab=starlink", icon: Server },
    { label: "This router: Settings", paletteKey: "serverSettings", href: "/server?tab=settings", icon: Server },
    { label: "This router: Access Logs", paletteKey: "serverAccessLogs", href: "/server?tab=access-logs", icon: Server },
    { label: "This router: Logs", paletteKey: "serverLogs", href: "/server?tab=logs", icon: Server },
    { label: "This router: Terminal", paletteKey: "serverTerminal", href: "/server?tab=terminal", icon: Server },
    { label: "Router: Ports", paletteKey: "routerPorts", href: "/router?tab=ports", icon: Router },
    { label: "Router: LAN", paletteKey: "routerLan", href: "/router?tab=lan", icon: Router },
    { label: "Router: Wi-Fi", paletteKey: "routerWifi", href: "/router?tab=wifi", icon: Router },
    { label: "Router: VPN", paletteKey: "routerVpn", href: "/router?tab=vpn", icon: Router },
    { label: "Router: Port Forwards", paletteKey: "routerForwards", href: "/router?tab=forwards", icon: Router },
]

/** The item's label in the current language. */
export function navItemLabel(item: NavItem): string {
    if (item.paletteKey) return i18n.t(`common:palette.pages.${item.paletteKey}`, { defaultValue: item.label })
    if (item.key) return i18n.t(`layout:nav.${item.key}`, { defaultValue: item.label })
    return item.label
}

// One entry per address; where two share one (Logs and Access Logs), the later, more specific one wins.
export const ALL_NAV_ITEMS: NavItem[] = [
    ...new Map(
        [
            ...NAV_SECTIONS.flatMap((s) => s.items.flatMap((i) => [i, ...(i.children ?? [])])),
            USERS_ITEM,
            ...LOG_PAGES,
            ALERTS_ITEM,
            SETTINGS_ITEM,
        ].map((i) => [i.href, i]),
    ).values(),
]

export const PALETTE_PAGES: NavItem[] = [...ALL_NAV_ITEMS, ...EXTRA_PAGES]

// `g` then the letter jumps to the page.
export const GO_KEYS: Record<string, string> = {
    d: "/dashboard", u: "/users", s: "/subscriptions", n: "/nodes", r: "/router",
}

export function goKeyFor(href: string): string | undefined {
    return Object.keys(GO_KEYS).find((key) => GO_KEYS[key] === href)
}

export function routeMatches(pathname: string, prefix: string): boolean {
    return pathname === prefix || pathname.startsWith(`${prefix}/`)
}

export function isItemActive(item: NavItem, pathname: string): boolean {
    return [item.href, ...(item.also ?? [])].some((prefix) => routeMatches(pathname, prefix))
}

export function isChildActive(item: NavItem, pathname: string): boolean {
    return (item.children ?? []).some((child) => isItemActive(child, pathname))
}

export function isGroupActive(item: NavItem, pathname: string): boolean {
    return isItemActive(item, pathname) || isChildActive(item, pathname)
}

/** The deepest nav item the path belongs to, so a child page marks its parent tab too. */
export function activeNavHref(pathname: string): string | undefined {
    // The most specific match wins, so /router/flow is Flow, not Router.
    let best: { href: string; len: number } | undefined
    const items = [...NAV_SECTIONS.flatMap((s) => s.items.flatMap((i) => [i, ...(i.children ?? [])])), USERS_ITEM, SETTINGS_ITEM]
    for (const item of items) {
        for (const prefix of [item.href, ...(item.also ?? [])]) {
            if (routeMatches(pathname, prefix) && prefix.length > (best?.len ?? -1)) best = { href: item.href, len: prefix.length }
        }
    }
    return best?.href
}
