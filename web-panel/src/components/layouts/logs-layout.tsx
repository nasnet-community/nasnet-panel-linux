import { Link, Outlet, useLocation, useNavigate } from "react-router"
import { useTranslation } from "react-i18next"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nasnet-community/ui"
import { LOG_PAGES, routeMatches } from "./nav-config"

/** The Logs page: a row of tabs at the top, one per log, each its own address. */
export function LogsLayout() {
    const { pathname } = useLocation()
    const navigate = useNavigate()
    const { t } = useTranslation("layout")
    const active = LOG_PAGES.find((p) => routeMatches(pathname, p.href))?.href ?? LOG_PAGES[0].href
    return (
        <Tabs value={active} onValueChange={(href) => navigate(href)}>
            <TabsList aria-label={t("nav.logs")}>
                {LOG_PAGES.map((page) => {
                    const Icon = page.icon
                    return (
                        <TabsTrigger key={page.href} value={page.href} asChild>
                            <Link to={page.href}>
                                <Icon />
                                {t(`nav.${page.key}`, { defaultValue: page.label })}
                            </Link>
                        </TabsTrigger>
                    )
                })}
            </TabsList>
            <TabsContent value={active}>
                <Outlet />
            </TabsContent>
        </Tabs>
    )
}
