import { Link, Outlet, useLocation, useNavigate } from "react-router"
import { useTranslation } from "react-i18next"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nasnet-community/ui"
import { TabStrip } from "@/components/motion"
import { LOG_PAGES, routeMatches } from "./nav-config"

/** The Logs page: a row of tabs at the top, one per log, each its own address. */
export function LogsLayout() {
    const { pathname } = useLocation()
    const navigate = useNavigate()
    const { t, i18n } = useTranslation("layout")
    const active = LOG_PAGES.find((p) => routeMatches(pathname, p.href))?.href ?? LOG_PAGES[0].href
    return (
        <Tabs dir={i18n.dir()} value={active} onValueChange={(href) => navigate(href)}>
            <TabStrip active={active}>
                <TabsList aria-label={t("nav.logs")}>
                    {LOG_PAGES.map((page) => {
                        const Icon = page.icon
                        const label = t(`nav.${page.key}`, { defaultValue: page.label })
                        return (
                            <TabsTrigger key={page.href} value={page.href} asChild>
                                <Link to={page.href}>
                                    <Icon />
                                    <span className="mo-steady" data-word={label}>{label}</span>
                                </Link>
                            </TabsTrigger>
                        )
                    })}
                </TabsList>
            </TabStrip>
            <TabsContent value={active}>
                <Outlet />
            </TabsContent>
        </Tabs>
    )
}
