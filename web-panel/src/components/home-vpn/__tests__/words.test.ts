import { afterEach, describe, expect, it } from "vitest"
import i18n, { resources } from "@/i18n"
import { ApiError } from "@/lib/api"
import { homeRunFailed, homeRunNeedsLogin, homeRunWorking, viewFailed, viewOn, viewSettingUp, viewVPS } from "@/test/fixtures/home-vpn"
import { overviewWorking } from "@/test/fixtures/setup"
import codes from "../../../../../internal/homevpn/domain/testdata/codes.json"
import { awayOf } from "../drawing"
import { problemWords, reasonOf } from "../say"
import { stagesOf } from "../stages-of"
import { headline, kindOf, peopleNames, type Kind } from "../story"

const NOW = Date.parse("2026-12-22T21:40:00Z")
const told = (kind: Kind, view = viewOn, run = homeRunFailed.internal) => headline({ kind, view, run, overview: overviewWorking, now: NOW, readAt: NOW - 3000 })

afterEach(() => i18n.changeLanguage("en"))

const has = (lng: "en" | "fa", path: string) => {
    let at: unknown = resources[lng].homeVpn
    for (const key of path.split(".")) at = (at as Record<string, unknown> | undefined)?.[key]
    return typeof at === "string" && at !== ""
}

describe.each(["en", "fa"] as const)("every word the server can answer with, in %s", (lng) => {
    it("has a text of its own", () => {
        const paths = [
            ...Object.keys(codes.errors).flatMap((code) => [`problem.${code}.title`, `problem.${code}.next`]),
            ...codes.found_in.map((where) => `site.${where}`),
            ...codes.step_states.map((state) => `stages.say.${state}`),
            ...codes.opened_by.flatMap((by) => [`portClosed.${by}`, `remove.port.${by}`, `remove.portSub.${by}`]),
            ...codes.why_not.map((why) => `notSetUp.${why}`),
            ...Object.entries(codes.steps).flatMap(([way, steps]) => steps.flatMap((id) => {
                const key = id === "start" ? `start_${way}` : id
                return [`stages.do.${key}`, `stages.ok.${key}`]
            })),
        ]
        expect(paths.filter((path) => !has(lng, path))).toEqual([])
    })

    it("tells every state and health", async () => {
        await i18n.changeLanguage(lng)
        const kinds = [...codes.healths, "switched_off", "setting_up", "held", "failed", "needs_login", "new_codes"] as Kind[]
        for (const kind of kinds) {
            const { title, lead } = told(kind)
            expect(title, kind).toBeTruthy()
            expect(lead, kind).toBeTruthy()
            expect(`${title} ${lead}`, kind).not.toMatch(/\{\{|[a-zA-Z]+\.[a-zA-Z]+(?!\.?\d)(?=\s|$)/)
        }
    })
})

describe("which page it is", () => {
    it("believes the job before the view, which is read less often", () => {
        expect(kindOf(viewSettingUp, undefined)).toBe("setting_up")
        expect(kindOf(viewSettingUp, homeRunNeedsLogin)).toBe("needs_login")
        expect(kindOf(viewFailed, homeRunWorking)).toBe("setting_up")
        // A job from long ago says nothing about a VPN server that is on.
        expect(kindOf(viewOn, homeRunFailed.internal)).toBe("working")
    })

    it("asks for new codes after another change too", () => {
        const view = { ...viewOn, people: viewOn.people.map((p) => ({ ...p, needs_new_code: p.name === "Mina" })) }
        expect(kindOf(view, undefined)).toBe("new_codes")
        expect(told("new_codes", view).title).toBe("1 person needs a new code")
    })
})

describe("what is said about the check", () => {
    it("never claims more than was seen", () => {
        const unseen = { ...viewOn, connected: 0, modem: { ...viewOn.modem!, outside: "unknown" as const, checked_at: null } }
        expect(told("working").lead).toBe("People can connect. Checked 10 minutes ago.")
        expect(told("working", unseen).lead).toMatch(/couldn’t be checked from outside/)
        expect(told("working", { ...unseen, connected: 1 }).lead).toBe("People can connect.")
        expect(told("working", viewVPS).lead).toBe("People can connect. Checked 3 seconds ago.")
        expect(awayOf("working", unseen).state).toBe("wait")
    })
})

describe("the stages", () => {
    it("leave out making the first code, unless that is what failed", () => {
        expect(stagesOf(homeRunWorking).map((s) => s.id)).toEqual(["modem", "site", "start", "test"])
        expect(stagesOf(homeRunFailed.vps_unreachable).map((s) => s.id)).toEqual(["sign_in", "install", "site", "start", "connect"])
        expect(stagesOf(homeRunFailed.internal).map((s) => s.id)).toContain("person")
    })
})

describe("what went wrong", () => {
    it("puts the numbers in, and falls back to the panel's own words", () => {
        expect(problemWords(homeRunFailed.port_taken.error!)).toEqual({ title: "Port 443 is taken", next: "It is used by nginx. Port 8443 is free." })
        expect(problemWords({ code: "from_later", params: null, message: "Something new." }).next).toBe("Something new.")
        expect(reasonOf(new ApiError("The VPS doesn't answer.", undefined, 409, { code: "vps_unreachable" }))).toBe("The VPS stopped answering")
        expect(reasonOf(new Error("boom"))).toBe("boom")
        const verdicts = [{ rule: "setup_vpn_server", level: "reject", field: "vpn_server.person", message: "Raise the limit or reset the usage first." }]
        expect(reasonOf(new ApiError("some answers need to change first", undefined, 400, { verdicts }))).toBe(verdicts[0].message)
    })

    it.each([0, undefined])("names no port when none is free: %s", async (free) => {
        const { next } = problemWords({ code: "port_taken", params: free === undefined ? { port: 443, holder: "nginx" } : { port: 443, holder: "nginx", free }, message: "" })
        expect(next).toBe("It is used by nginx, and no other port is free. Make one free, then try again.")
        await i18n.changeLanguage("fa")
        const fa = problemWords({ code: "port_taken", params: { port: 443, holder: "another program", free: 0 }, message: "" }).next
        expect(fa).toBe("برنامه دیگری از آن استفاده می کند و پورت دیگری آزاد نیست. یکی را آزاد کنید و دوباره امتحان کنید.")
    })

    it("has its own words for a router that took too long, in both languages", async () => {
        const late = new ApiError("Request timed out", "TIMEOUT")
        expect(reasonOf(late)).toBe("The router took too long to answer. Look again in a minute.")
        await i18n.changeLanguage("fa")
        expect(reasonOf(late)).toBe("جواب روتر خیلی طول کشید. یک دقیقه دیگر دوباره نگاه کنید.")
    })

    it("turns the reason inside it too, in Persian", async () => {
        await i18n.changeLanguage("fa")
        const next = (code: string, params: Record<string, string | number>) => problemWords({ code, params, message: "" }).next
        expect(next("vps_unfit", { why: "its address is not in Iran" })).toBe("مشکل: آدرس آن در ایران نیست. یک VPS دیگر انتخاب کنید.")
        expect(next("install_failed", { what: "the call to port 443" })).toBe("در این مرحله متوقف شد: امتحان پورت 443. چیزی روی VPS نمانده و می توانید دوباره امتحان کنید.")
        expect(next("port_taken", { holder: "nginx", port: 443, free: 8443 })).toBe("\u200f\u2066nginx\u2069 از آن استفاده می کند. پورت 8443 آزاد است.")
        expect(next("port_taken", { holder: "another program", port: 443, free: 8443 })).toBe("برنامه دیگری از آن استفاده می کند. پورت 8443 آزاد است.")
    })
})

it("names a few people and counts the rest", () => {
    const people = ["Sara", "Reza", "Mina", "Nima", "Leila"].map((name, i) => ({ ...viewOn.people[0], subscription_id: i, name }))
    expect(peopleNames(viewOn)).toBe("Sara, Reza and Mina")
    expect(peopleNames({ ...viewOn, people })).toBe("Sara, Reza, Mina and 2 more")
})
