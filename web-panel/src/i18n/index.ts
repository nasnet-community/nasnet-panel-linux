import i18n from "i18next"
import LanguageDetector from "i18next-browser-languagedetector"
import { initReactI18next } from "react-i18next"
import enLayout from "./locales/en/layout.json"
import enLogin from "./locales/en/login.json"
import faLayout from "./locales/fa/layout.json"
import faLogin from "./locales/fa/login.json"
import enCommon from "./locales/en/common.json"
import enDashboard from "./locales/en/dashboard.json"
import enUsers from "./locales/en/users.json"
import enLogs from "./locales/en/logs.json"
import enSubscriptions from "./locales/en/subscriptions.json"
import enNodes from "./locales/en/nodes.json"
import enNode from "./locales/en/node.json"
import enRouter from "./locales/en/router.json"
import enSetupRouter from "./locales/en/setupRouter.json"
import enCertificates from "./locales/en/certificates.json"
import enSettings from "./locales/en/settings.json"
import enChats from "./locales/en/chats.json"
import enCustomer from "./locales/en/customer.json"
import faCommon from "./locales/fa/common.json"
import faDashboard from "./locales/fa/dashboard.json"
import faUsers from "./locales/fa/users.json"
import faLogs from "./locales/fa/logs.json"
import faSubscriptions from "./locales/fa/subscriptions.json"
import faNodes from "./locales/fa/nodes.json"
import faNode from "./locales/fa/node.json"
import faRouter from "./locales/fa/router.json"
import faSetupRouter from "./locales/fa/setupRouter.json"
import faCertificates from "./locales/fa/certificates.json"
import faSettings from "./locales/fa/settings.json"
import faChats from "./locales/fa/chats.json"
import faCustomer from "./locales/fa/customer.json"
import enNodeNet from "./locales/en/nodeNet.json"
import enStarlink from "./locales/en/starlink.json"
import enCores from "./locales/en/cores.json"
import faNodeNet from "./locales/fa/nodeNet.json"
import faStarlink from "./locales/fa/starlink.json"
import faCores from "./locales/fa/cores.json"
import enRouting from "./locales/en/routing.json"
import faRouting from "./locales/fa/routing.json"
import enLib from "./locales/en/lib.json"
import faLib from "./locales/fa/lib.json"
import enMachine from "./locales/en/machine.json"
import faMachine from "./locales/fa/machine.json"
import enFlag from "@/assets/flags/en.svg"
import faFlag from "@/assets/flags/fa.svg"
import enSetupServer from "./locales/en/setupServer.json"
import faSetupServer from "./locales/fa/setupServer.json"
import enServer from "./locales/en/server.json"
import faServer from "./locales/fa/server.json"
import enSays from "./locales/en/says.json"
import faSays from "./locales/fa/says.json"
import enHomeVpn from "./locales/en/homeVpn.json"
import faHomeVpn from "./locales/fa/homeVpn.json"
import enDns from "./locales/en/dns.json"
import faDns from "./locales/fa/dns.json"

export const LANGUAGE_STORAGE_KEY = "nasnet-panel.language"

export type LanguageCode = "en" | "fa"

export interface LanguageInfo {
    code: LanguageCode
    /** In its own script, so someone who can't read the current language still finds theirs. */
    nativeName: string
    dir: "ltr" | "rtl"
    flag: string
}

export const LANGUAGES: LanguageInfo[] = [
    { code: "en", nativeName: "English", dir: "ltr", flag: enFlag },
    { code: "fa", nativeName: "فارسی", dir: "rtl", flag: faFlag },
]

export const resources = {
    en: { layout: enLayout, login: enLogin, common: enCommon, dashboard: enDashboard, users: enUsers, logs: enLogs, subscriptions: enSubscriptions, nodes: enNodes, node: enNode, router: enRouter, certificates: enCertificates, settings: enSettings, chats: enChats, customer: enCustomer, nodeNet: enNodeNet, starlink: enStarlink, cores: enCores, routing: enRouting, lib: enLib, machine: enMachine, setupServer: enSetupServer, server: enServer, setupRouter: enSetupRouter, says: enSays, homeVpn: enHomeVpn, dns: enDns },
    fa: { layout: faLayout, login: faLogin, common: faCommon, dashboard: faDashboard, users: faUsers, logs: faLogs, subscriptions: faSubscriptions, nodes: faNodes, node: faNode, router: faRouter, certificates: faCertificates, settings: faSettings, chats: faChats, customer: faCustomer, nodeNet: faNodeNet, starlink: faStarlink, cores: faCores, routing: faRouting, lib: faLib, machine: faMachine, setupServer: faSetupServer, server: faServer, setupRouter: faSetupRouter, says: faSays, homeVpn: faHomeVpn, dns: faDns },
} as const

export function getLanguageInfo(code: string | undefined): LanguageInfo {
    return LANGUAGES.find((l) => code?.startsWith(l.code)) ?? LANGUAGES[0]
}

function applyDocumentLanguage(code: string) {
    if (typeof document === "undefined") return
    const info = getLanguageInfo(code)
    document.documentElement.lang = info.code
    document.documentElement.dir = info.dir
}

void i18n
    .use(LanguageDetector)
    .use(initReactI18next)
    .init({
        resources,
        ns: Object.keys(resources.en),
        defaultNS: "layout",
        fallbackLng: "en",
        supportedLngs: LANGUAGES.map((l) => l.code),
        nonExplicitSupportedLngs: true,
        load: "languageOnly",
        detection: {
            order: ["localStorage", "navigator"],
            lookupLocalStorage: LANGUAGE_STORAGE_KEY,
            // Only an explicit choice is stored, so the default keeps following the browser.
            caches: [],
        },
        interpolation: { escapeValue: false },
        returnNull: false,
        react: { useSuspense: false },
    })

applyDocumentLanguage(i18n.resolvedLanguage ?? "en")
i18n.on("languageChanged", (lng) => applyDocumentLanguage(i18n.resolvedLanguage ?? lng))

export function setLanguage(code: LanguageCode) {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, code)
    void i18n.changeLanguage(code)
}

export default i18n
