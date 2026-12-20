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
    { code: "en", nativeName: "English", dir: "ltr", flag: "/flags/en.svg" },
    { code: "fa", nativeName: "فارسی", dir: "rtl", flag: "/flags/fa.svg" },
]

export const resources = {
    en: { layout: enLayout, login: enLogin, common: enCommon, dashboard: enDashboard, users: enUsers, logs: enLogs, subscriptions: enSubscriptions, nodes: enNodes, node: enNode, router: enRouter, certificates: enCertificates, settings: enSettings, chats: enChats, customer: enCustomer, nodeNet: enNodeNet, starlink: enStarlink, cores: enCores, routing: enRouting, lib: enLib },
    fa: { layout: faLayout, login: faLogin, common: faCommon, dashboard: faDashboard, users: faUsers, logs: faLogs, subscriptions: faSubscriptions, nodes: faNodes, node: faNode, router: faRouter, certificates: faCertificates, settings: faSettings, chats: faChats, customer: faCustomer, nodeNet: faNodeNet, starlink: faStarlink, cores: faCores, routing: faRouting, lib: faLib },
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

const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹"

// Numbers put into Farsi text ({{count}}, {{seconds}}) are written in Persian digits.
// Strings, such as versions, IPs and names, are left as they are. Same as nasnet-panel.
const digitFormatter = {
    type: "formatter" as const,
    init: () => {},
    add: () => {},
    addCached: () => {},
    format: (value: unknown, _format: string | undefined, lng: string | undefined) =>
        typeof value === "number" && lng?.startsWith("fa")
            ? String(value).replace(/\d/g, (d) => PERSIAN_DIGITS[Number(d)]).replace(".", "٫")
            : value,
}

void i18n
    .use(LanguageDetector)
    .use(digitFormatter)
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
        interpolation: { escapeValue: false, alwaysFormat: true },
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
