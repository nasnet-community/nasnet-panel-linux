import { afterEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import { EVENT_LOOK, eventText } from "../event-text"

const params = { line: "Home fiber", vpn: "NasNet VPN", instead_of: "Frankfurt", by: "admin", name: "Omid", days: 30, bytes: 10 * 1024 ** 3, seconds: 17_160, version: "v1.5.0", server: "Local", subscription_id: 7 }
const say = (kind: string, more = {}) => eventText({ at: "2026-12-22T21:02:00Z", kind, text_key: `events.${kind}`, params: { ...params, ...more } }, "server")

afterEach(async () => { await i18n.changeLanguage("en") })

describe("eventText", () => {
    it("has words for every kind it draws, in both languages", async () => {
        for (const language of ["en", "fa"]) {
            await i18n.changeLanguage(language)
            for (const kind of Object.keys(EVENT_LOOK)) {
                expect(say(kind), `${language} ${kind}`).toBeTruthy()
                expect(say(kind), `${language} ${kind}`).not.toMatch(/events\.|\{\{|undefined|NaN/)
            }
        }
    })

    it("says that foreign sites were blocked only when they were", () => {
        expect(say("vpn_stopped", { blocked: true })).toContain("blocked")
        expect(say("vpn_stopped", { blocked: false })).not.toContain("blocked")
    })

    it("calls the built-in server by a name people know", () => {
        expect(say("server_stopped")).toContain("This server")
    })

    it("leaves out a kind it doesn't know", () => {
        expect(say("brand_new")).toBeNull()
    })
})
