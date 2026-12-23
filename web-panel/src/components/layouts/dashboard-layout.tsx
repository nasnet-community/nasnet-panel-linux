import { Link, Outlet, useLocation, useNavigate } from "react-router"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"
import { Archive, ChevronDown, LogOut, Settings, Users, Wrench } from "lucide-react"
import {
    Alert,
    AppFooter,
    AppHeader,
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
    MobileNav,
    Spinner,
    TopNav,
    type NavItem as UiNavItem,
    type RenderLink,
} from "@nasnet-community/ui"
import logo from "@/assets/nasnet-logo.png"
import { useAuthStore } from "@/store/auth-store"
import { EventsProvider } from "@/components/providers/events-provider"
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog"
import { ErrorBoundary } from "@/components/ui/error-boundary"
import { useSettings } from "@/lib/queries"
import { queryKeys } from "@/lib/queries/keys"
import { settingsApi } from "@/lib/api/settings"
import { CommandPalette } from "@/components/command-palette/command-palette"
import { useCommandPalette } from "@/store/command-palette-store"
import { ShortcutsDialog } from "@/components/command-palette/shortcuts-dialog"
import { useGlobalShortcuts } from "@/hooks/use-global-shortcuts"
import { ALERTS_ITEM, NAV_SECTIONS, SETTINGS_ITEM, USERS_ITEM, activeNavHref, type NavItem } from "./nav-config"
import { useNavBadges, type NavBadges, type NavBadgeValue } from "./use-nav-badges"
import { AlertsBell } from "./alerts-bell"
import { SearchField } from "./search-field"
import { ThemeSwitch } from "./theme-switch"
import { LanguageMenu } from "./language-menu"
import { GuideLink } from "./guide-link"
import { LiveStatus } from "./live-status"


const renderLink: RenderLink = ({ href, ...rest }) => <Link to={href} {...rest} />

function badgeProps(value?: NavBadgeValue): Pick<UiNavItem, "badge" | "badgeTone"> {
    if (!value || !(value.count > 0) || value.dot) return {}
    return { badge: value.count, badgeTone: value.tone === "danger" ? "destructive" : "warning" }
}

function toUiItem(item: NavItem, badges: NavBadges, t: TFunction<"layout">): UiNavItem {
    return {
        id: item.href,
        label: item.key ? t(`nav.${item.key}`, { defaultValue: item.label }) : item.label,
        href: item.href,
        icon: item.icon,
        ...badgeProps(item.badgeKey ? badges[item.badgeKey] : undefined),
        children: item.children?.map((c) => toUiItem(c, badges, t)),
    }
}

function navItems(badges: NavBadges, t: TFunction<"layout">): UiNavItem[] {
    return NAV_SECTIONS.flatMap((section) => section.items.map((i) => toUiItem(i, badges, t)))
}

function AccountMenu({ username, updateDot, onLogout }: { username: string; updateDot?: NavBadgeValue; onLogout: () => void }) {
    const navigate = useNavigate()
    const { t } = useTranslation("layout")
    const hasUpdate = !!updateDot && updateDot.count > 0
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="outline" className="max-md:hidden" aria-label={t("menu.account", { name: username })}>
                    <span className="flex size-6 items-center justify-center rounded-full bg-accent text-xs font-semibold">
                        {username.charAt(0).toUpperCase()}
                    </span>
                    <span className="max-w-[160px] truncate">{username}</span>
                    {hasUpdate && <span role="img" aria-label={updateDot.label} className="size-2 rounded-full bg-warning" />}
                    <ChevronDown className="text-muted-foreground" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="font-normal">
                    <span className="block text-sm font-medium">{username}</span>
                    <span className="block text-xs text-muted-foreground">{t("menu.role")}</span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <ThemeSwitch />
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => navigate(USERS_ITEM.href)}>
                    <Users />
                    {t("nav.users")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => navigate("/backup")}>
                    <Archive />
                    {t("menu.backup")}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => navigate(SETTINGS_ITEM.href)}>
                    <Settings />
                    <span className="flex-1">{t("menu.settings")}</span>
                    {hasUpdate && <span role="img" aria-label={updateDot.label} className="size-2 rounded-full bg-warning" />}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={onLogout} className="text-destructive-text focus:text-destructive-text">
                    <LogOut />
                    {t("menu.logout")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

function MobileMenuFooter({ onLogout }: { onLogout: () => void }) {
    const { t } = useTranslation("layout")
    return (
        <div className="flex flex-col gap-2 p-1">
            <ThemeSwitch />
            <Button variant="ghost" className="justify-start text-destructive-text" onClick={onLogout}>
                <LogOut />
                {t("menu.logout")}
            </Button>
        </div>
    )
}

export function DashboardLayout() {
    const navigate = useNavigate()
    const { pathname } = useLocation()
    const user = useAuthStore((state) => state.user)
    const logout = useAuthStore((state) => state.logout)
    const isLoading = useAuthStore((state) => state.isLoading)
    const { t } = useTranslation("layout")
    const badges = useNavBadges()
    const setPaletteOpen = useCommandPalette((s) => s.setOpen)
    // Same query as the nav badges, so no extra request.
    const { data: status } = useQuery({
        queryKey: queryKeys.settingsStatus(),
        queryFn: () => settingsApi.getStatus(),
        refetchInterval: 5 * 60_000,
        staleTime: 60_000,
    })
    const { data: settingsByCategory } = useSettings()
    const maintenanceSettings = settingsByCategory?.maintenance ?? []
    const globalMaintenanceActive =
        maintenanceSettings.find((s) => s.key === "maintenance_mode_enabled")?.value === "true"
    const maintenanceMessage =
        maintenanceSettings.find((s) => s.key === "maintenance_mode_message")?.value || ""

    useGlobalShortcuts()

    const handleLogout = async () => {
        await logout()
        navigate("/login")
    }

    const items = navItems(badges, t)
    const activeId = activeNavHref(pathname) ?? (pathname.startsWith(ALERTS_ITEM.href) ? ALERTS_ITEM.href : undefined)
    const username = user?.username || "Admin"
    const version = status?.hub.version

    // AppHeader's brand is a plain link; keep it inside the SPA.
    const onHeaderClick = (e: React.MouseEvent<HTMLElement>) => {
        const a = (e.target as HTMLElement).closest("a")
        if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        const href = a.getAttribute("href")
        if (href?.startsWith("/")) {
            e.preventDefault()
            navigate(href)
        }
    }

    return (
        <EventsProvider>
        <ConfirmDialogProvider>
        {isLoading ? (
            <div className="flex min-h-screen items-center justify-center bg-background">
                <Spinner />
            </div>
        ) : (
            <div className="flex min-h-screen flex-col bg-background">
                <AppHeader
                    logo={logo}
                    title={t("brand")}
                    homeHref="/dashboard"
                    onClick={onHeaderClick}
                    actions={
                        <>
                            <LiveStatus />
                            <SearchField onOpen={() => setPaletteOpen(true)} />
                            <LanguageMenu />
                            <AlertsBell />
                            <AccountMenu username={username} updateDot={badges.settings} onLogout={handleLogout} />
                            <MobileNav
                                items={[...items, toUiItem(USERS_ITEM, badges, t), toUiItem(SETTINGS_ITEM, badges, t)]}
                                activeId={activeId}
                                renderLink={renderLink}
                                title={t("brand")}
                                menuLabel={t("menu.open")}
                                footer={<MobileMenuFooter onLogout={handleLogout} />}
                            />
                        </>
                    }
                />
                {/* MikroTik's section tabs are taller (py-5) than nasnet-ui's default (py-3). */}
                <TopNav items={items} activeId={activeId} renderLink={renderLink} aria-label={t("sectionsLabel")} innerClassName="[&>a]:py-5 [&>div>*]:py-5" />

                <main className="mx-auto flex w-full max-w-[1280px] flex-1 flex-col gap-6 px-4 py-6 sm:px-8">
                    <ErrorBoundary>
                        {globalMaintenanceActive && (
                            <Alert variant="warning" role="status">
                                <Wrench />
                                <span>
                                    <strong>{t("maintenance.active")}</strong>
                                    {maintenanceMessage ? (
                                        <>
                                            {" "}
                                            <q dir="auto">{maintenanceMessage}</q>
                                        </>
                                    ) : null}{" "}
                                    {t("maintenance.effect")}
                                </span>
                            </Alert>
                        )}
                        <Outlet />
                        <GuideLink />
                    </ErrorBoundary>
                </main>

                <AppFooter>
                    <span>{t("footer", { year: new Date().getFullYear(), brand: t("brand") })}{version ? <span dir="ltr"> {version}</span> : null}</span>
                </AppFooter>

                <ShortcutsDialog />
                <CommandPalette onLogout={handleLogout} />
            </div>
        )}
        </ConfirmDialogProvider>
        </EventsProvider>
    )
}
