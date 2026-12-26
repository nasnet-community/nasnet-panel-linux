import { describe, expect, it } from "vitest"
import { panelSays } from "@/lib/panel-says"
import i18n from "@/i18n"
import { providers } from "@/test/fixtures/dns"
import { added, kindOfServer, providerOf, serversOf, shifted } from "../dns-servers"

const [quad9] = providers
const level3 = providers[3]

describe("DNS servers", () => {
    it("come encrypted when they can, two plain ones otherwise", () => {
        expect(serversOf(quad9, "https")).toEqual(["https://dns.quad9.net/dns-query"])
        expect(serversOf(quad9, "plain")).toEqual(["9.9.9.9", "149.112.112.112"])
        expect(serversOf(level3, "https")).toEqual(["4.2.2.1", "4.2.2.2"])
    })

    it("are known by their own kind of names only", () => {
        expect(providerOf("tls://dns.quad9.net", "foreign", providers)?.id).toBe("quad9")
        expect(providerOf("9.9.9.9", "domestic", providers)).toBeUndefined()
        expect([kindOfServer("9.9.9.9:53"), kindOfServer("tls://a.b"), kindOfServer("https://a.b/c")]).toEqual(["plain", "tls", "https"])
    })

    it("stay four at most, without doubles", () => {
        expect(added(["a", "b"], ["b", "c"])).toEqual(["a", "b", "c"])
        expect(added(["a", "b", "c"], ["d", "e"])).toEqual(["a", "b", "c", "d"])
        expect(shifted(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"])
    })

    it("are named in Persian answers too", async () => {
        await i18n.changeLanguage("fa")
        expect(panelSays("https://dns.quad9.net/dns-query didn't answer.")).toContain("جواب نداد")
        expect(panelSays("178.22.122.100 is a domestic server. It may give wrong answers for foreign names.")).toContain("سرور داخلی")
        await i18n.changeLanguage("en")
    })
})
