import { BookOpen } from "lucide-react"
import { useLocation } from "react-router"
import { useTranslation } from "react-i18next"
import { getLanguageInfo } from "@/i18n"
import { routeMatches } from "./nav-config"

const GUIDE_BASE = "https://www.joinnasnet.com"

// Panel page → its page in the Nasnet Linux guides. Most specific first.
const GUIDE_PAGES: [string, string][] = [
    ["/dashboard", "dashboard"],
    ["/users", "users"],
    ["/subscriptions", "subscriptions"],
    ["/hosts", "server/hosts"],
    ["/nodes", "server"],
    ["/server", "server"],
    ["/wan", "server"],
    ["/lan", "server"],
    ["/wifi", "server"],
    ["/vpn", "server"],
    ["/vpn-server", "server"],
    ["/router", "server"],
    ["/certificates", "certificates"],
    ["/access-logs", "server/access-logs"],
    ["/access-history", "server/access-history"],
    ["/audit", "audit-log"],
    ["/alerts", "alerts"],
    ["/backup", "backup"],
    ["/settings", "settings"],
    ["/chats", "telegram-bot"],
]

export function guideUrl(pathname: string, language: string): string {
    const page = GUIDE_PAGES.find(([prefix]) => routeMatches(pathname, prefix))?.[1]
    return `${GUIDE_BASE}/${language}/guides/nasnet-linux/${page ? `${page}/` : ""}`
}

/** "Read the user guide" under each page, as in nasnet-panel. */
export function GuideLink() {
    const { pathname } = useLocation()
    const { t, i18n } = useTranslation("layout")
    return (
        <footer className="text-center text-sm">
            <a
                href={guideUrl(pathname, getLanguageInfo(i18n.resolvedLanguage).code)}
                target="_blank"
                rel="noopener noreferrer"
                className="relative tap inline-flex items-center gap-1 text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
                <BookOpen className="size-4" aria-hidden />
                {t("userGuide")}
            </a>
        </footer>
    )
}
