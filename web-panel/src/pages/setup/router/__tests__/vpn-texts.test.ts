import { describe, expect, it } from "vitest"
import codes from "../../../../../../internal/homevpn/domain/testdata/codes.json"
import enTab from "@/i18n/locales/en/homeVpn.json"
import en from "@/i18n/locales/en/setupRouter.json"
import faTab from "@/i18n/locales/fa/homeVpn.json"
import fa from "@/i18n/locales/fa/setupRouter.json"

type Tree = { [key: string]: string | Tree }
const text = (tree: Tree, path: string) => path.split(".").reduce<string | Tree | undefined>((at, key) => (typeof at === "object" ? at[key] : undefined), tree)

/** The router's own list of codes, and where this wizard has the words for each. */
const wanted = [
    ...codes.forward_reason.map((reason) => `guide.${reason}`),
    ...codes.vps.filter((result) => result !== "ready").map((result) => `vpsCheck.${result}`),
]

describe.each([["English", en], ["Persian", fa]])("the VPN server in %s", (_, texts) => {
    it("has words for everything the router can say", () => {
        expect(wanted.filter((path) => typeof text(texts.vpnServer, path) !== "string")).toEqual([])
    })
})

const flat = (tree: Tree, path = ""): [string, string][] => Object.entries(tree).flatMap(([key, at]) => (typeof at === "string" ? [[path + key, at] as [string, string]] : flat(at, `${path}${key}.`)))
const plain = (words: string) => words.replace(/<\/?\w+>/g, "")

describe("the Persian of the wizard and the VPN server tab", () => {
    // Names, and what is written in English on a modem's or a provider's own page.
    const NAMES = /\b(VPN|VPS|IP|QR|WAN|SSH|Xray|root|v2rayNG?|Streisand|V2Box|Port forwarding|Virtual server|Firewall|Security group|home\.example\.com)\b|\{\{\w+\}\}/g

    it("has only names in Latin letters", () => {
        const left = [...flat(fa.vpnServer), ...flat(faTab)].filter(([, words]) => /[a-z]/i.test(plain(words).replace(NAMES, "")))
        expect(left).toEqual([])
    })

    it("says the same thing the same way in both", () => {
        const english = new Map(flat(enTab).map(([key, words]) => [plain(words), key]))
        const both = flat(en.vpnServer).filter(([, words]) => english.has(plain(words)))
        expect(both.length).toBeGreaterThan(25)
        const other = both.map(([key, words]) => [text(fa.vpnServer, key), text(faTab, english.get(plain(words))!)] as [string, string])
        expect(other.filter(([wizard, tab]) => plain(wizard) !== plain(tab))).toEqual([])
    })
})
