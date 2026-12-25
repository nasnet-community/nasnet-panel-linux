import { Fragment } from "react"
import { Link, Outlet, useLocation, useNavigate } from "react-router"
import { useQuery } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { ChevronDown, LogOut, Wrench } from "lucide-react"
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
import { AdvancedLine } from "@/components/mode/advanced-line"
import { ModeMenuRows, ModePicker, ModeSwitchProvider } from "@/components/mode/mode-switch"
import { useHasHomeVPN, useMode, useSettings } from "@/lib/queries"
import { queryKeys } from "@/lib/queries/keys"
import { settingsApi } from "@/lib/api/settings"
import { TabStrip } from "@/components/motion"
import { CommandPalette } from "@/components/command-palette/command-palette"
import { useCommandPalette } from "@/store/command-palette-store"
import { ShortcutsDialog } from "@/components/command-palette/shortcuts-dialog"
import { useGlobalShortcuts } from "@/hooks/use-global-shortcuts"
import {
    BACKUP_ITEM, DASHBOARD, SETTINGS_ITEM, USERS_ITEM, activeNavHref, advancedPage, navFor, navItemLabel, type NavItem,
} from "./nav-config"
import { useNavBadges, type NavBadges, type NavBadgeValue } from "./use-nav-badges"
import { AlertsBell } from "./alerts-bell"
import { SearchField } from "./search-field"
import { ThemeRow, ThemeSwitch } from "./theme-switch"
import { LanguageMenu, LanguagePicker } from "./language-menu"
import { GuideLink } from "./guide-link"
import { LiveStatus } from "./live-status"

// The account's own pages, under the tabs on phones and in the menu on desktop.
const ACCOUNT_ITEMS = [USERS_ITEM, BACKUP_ITEM, SETTINGS_ITEM]

const renderLink: RenderLink = ({ href, ...rest }) => <Link to={href} {...rest} />

// The phone menu has room only for links: the language goes before the first one, a line before the account's.
const renderMenuLink: RenderLink = (props) => (
    <Fragment>
        {props.href === DASHBOARD.href && <div className="px-3 pt-2 pb-3"><LanguagePicker /></div>}
        {props.href === ACCOUNT_ITEMS[0].href && <hr className="-mx-2 my-2 border-border" />}
        {renderLink(props)}
    </Fragment>
)

function badgeProps(value?: NavBadgeValue): Pick<UiNavItem, "badge" | "badgeTone"> {
    if (!value || !(value.count > 0) || value.dot) return {}
    return { badge: value.count, badgeTone: value.tone === "danger" ? "destructive" : "warning" }
}

function toUiItem(item: NavItem, badges: NavBadges): UiNavItem {
    return {
        id: item.href,
        label: navItemLabel(item),
        href: item.href,
        icon: item.icon,
        ...badgeProps(item.badgeKey ? badges[item.badgeKey] : undefined),
    }
}

// The open tab is bold; its neighbours shouldn't move for that.
const steady = (item: UiNavItem): UiNavItem => ({ ...item, label: <span className="mo-steady" data-word={item.label}>{item.label}</span> })

function AccountMenu({ username, updateDot, onLogout }: { username: string; updateDot?: NavBadgeValue; onLogout: () => void }) {
    const navigate = useNavigate()
    const { t, i18n } = useTranslation("layout")
    const hasUpdate = !!updateDot && updateDot.count > 0
    return (
        <DropdownMenu dir={i18n.dir()}>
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
            <DropdownMenuContent align="end" className="w-[264px]">
                <DropdownMenuLabel className="truncate text-sm tracking-normal normal-case">{username}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                <ModeMenuRows />
                <DropdownMenuSeparator />
                {ACCOUNT_ITEMS.map((item) => (
                    <DropdownMenuItem key={item.href} onSelect={() => navigate(item.href)}>
                        <item.icon />
                        <span className="flex-1">{navItemLabel(item)}</span>
                        {item === SETTINGS_ITEM && hasUpdate && (
                            <span role="img" aria-label={updateDot.label} className="size-2 rounded-full bg-warning" />
                        )}
                    </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <ThemeSwitch />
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
        <div className="flex flex-col px-3 pt-2">
            <ModePicker />
            <div className="mt-3"><ThemeRow /></div>
            <Button variant="ghost" className="-mx-2 h-11 justify-start px-2 text-base text-destructive-text" onClick={onLogout}>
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
    const { role, mode, known } = useMode()
    const hasHomeVPN = useHasHomeVPN()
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

    useGlobalShortcuts(role)

    const handleLogout = async () => {
        await logout()
        navigate("/login")
    }

    const tabs = navFor(role, mode, hasHomeVPN)
    const items = tabs.map((item) => toUiItem(item, badges))
    const activeId = activeNavHref([...tabs, ...ACCOUNT_ITEMS], pathname)
    const hiddenPage = mode === "easy" ? advancedPage(role, pathname) : undefined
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
        <ModeSwitchProvider>
        {isLoading ? (
            <div className="flex min-h-screen items-center justify-center bg-background">
                <Spinner />
            </div>
        ) : (
            <div className="flex min-h-dvh flex-col bg-background">
                <AppHeader
                    logo={logo}
                    title={t("brand")}
                    homeHref="/dashboard"
                    onClick={onHeaderClick}
                    actions={
                        <>
                            <LiveStatus />
                            <SearchField onOpen={() => setPaletteOpen(true)} />
                            <LanguageMenu className="max-md:hidden" />
                            <AlertsBell />
                            <AccountMenu username={username} updateDot={badges.settings} onLogout={handleLogout} />
                            <MobileNav
                                items={[...items, ...ACCOUNT_ITEMS.map((item) => toUiItem(item, badges))]}
                                activeId={activeId}
                                renderLink={renderMenuLink}
                                title={t("brand")}
                                menuLabel={t("menu.open")}
                                footer={<MobileMenuFooter onLogout={handleLogout} />}
                            />
                        </>
                    }
                />
                {/* MikroTik's section tabs are taller (py-5) than nasnet-ui's default (py-3). */}
                <TabStrip active={activeId} tabs={tabs.map((item) => item.href).join()} instant={String(known)}>
                    <TopNav items={items.map(steady)} activeId={activeId} renderLink={renderLink} aria-label={t("sectionsLabel")} innerClassName="[&>a]:py-5 [&>div>*]:py-5" />
                </TabStrip>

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
                        {hiddenPage && <AdvancedLine page={navItemLabel(hiddenPage)} />}
                        <Outlet />
                        <GuideLink />
                    </ErrorBoundary>
                </main>

                <AppFooter>
                    <span>{t("footer", { year: new Date().getFullYear(), brand: t("brand") })}{version ? <> <span dir="ltr">{version}</span></> : null}</span>
                </AppFooter>

                <ShortcutsDialog />
                <CommandPalette onLogout={handleLogout} />
            </div>
        )}
        </ModeSwitchProvider>
        </ConfirmDialogProvider>
        </EventsProvider>
    )
}
