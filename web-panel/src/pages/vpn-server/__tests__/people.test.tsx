import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { screen, waitFor, within } from "@testing-library/react"
import i18n from "@/i18n"
import { ApiError } from "@/lib/api"
import { dayOf, daysBetween, endOfDay, extendDay } from "@/lib/calendar"
import { toast } from "@/lib/toast"
import type { HomeVPNPerson, HomeVPNView } from "@/lib/types/home-vpn"
import { openRouterPage } from "@/test/router-page"
import { limited, personLink, viewLimits, viewOn } from "@/test/fixtures/home-vpn"
import { routerEasy } from "@/test/fixtures/setup"

const GB = 1024 ** 3
const [sara, reza, , omid] = limited

beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers({ now: new Date("2026-12-22T21:40:00Z"), toFake: ["Date"] })
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
    for (const kind of ["success", "error", "warning", "info"] as const) vi.spyOn(toast, kind).mockReturnValue(1)
})
afterEach(async () => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await i18n.changeLanguage("en")
})

const open = (view: unknown = viewLimits, answers: Record<string, unknown> = {}) => openRouterPage("/vpn-server", routerEasy, { "GET /home-vpn": view, ...answers })
/** Opens the tab, then the dialog behind this button. */
async function press(button: string, view?: unknown, answers?: Record<string, unknown>) {
    const page = await open(view, answers)
    await page.user.click(await screen.findByRole("button", { name: button }))
    await screen.findByRole("dialog")
    return { ...page, click: (name: string) => page.user.click(dialog().getByRole("button", { name })) }
}
const dialog = () => within(screen.getByRole("dialog"))
const field = (name: string) => dialog().getByRole("textbox", { name })
const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
const row = (name: string) => within(screen.getByText(name, { selector: "bdi" }).closest("li")!)
const withOmid = (over: Partial<HomeVPNPerson>): HomeVPNView => ({ ...viewLimits, people: [sara, { ...omid, ...over }] })
const PATCH = "PATCH /home-vpn/people/7"

describe("the list", () => {
    it("tells what everybody used, how long they have, and who is stopped", async () => {
        await open()
        await screen.findByRole("heading", { name: "1 of 4 people connected" })
        expect(row("Sara").getByText("21 GB of 50 GB")).toBeVisible()
        expect(row("Sara").getByRole("meter", { name: "Traffic limit" })).toHaveAttribute("aria-valuenow", "42")
        expect(row("Sara").getByText(`${daysBetween(dayOf(Date.now()), dayOf(sara.ends_at!))} days`)).toBeVisible()
        expect(row("Reza").getByText("Limit reached")).toBeVisible()
        expect(row("Reza").getByText("No end date")).toBeVisible()
        expect(row("Mina").getByText("End date passed")).toBeVisible()
        expect(row("Mina").getByText("No limit")).toBeVisible()
        expect(row("Mina").getByText("Ended")).toBeVisible()
        // The switch is what somebody chose, not whether they get in.
        expect(row("Reza").getByRole("switch", { name: "Reza can connect" })).toBeChecked()
        expect(row("Omid").getByText("Switched off")).toBeVisible()
        expect(row("Omid").getByRole("switch", { name: "Omid can connect" })).not.toBeChecked()
        // Only an icon, so hovering has to say what it is.
        const code = row("Sara").getByRole("button", { name: "QR code for Sara" })
        expect(code.textContent).toBe("")
        expect(code).toHaveAttribute("title", "QR code for Sara")
    })

    it("has all of it on a phone too", async () => {
        vi.spyOn(window, "matchMedia").mockImplementation((media) => ({ matches: true, media, addEventListener() {}, removeEventListener() {} }) as never)
        const { user } = await open()
        await screen.findByRole("heading", { name: "1 of 4 people connected" })
        expect(row("Sara").getByText("21 GB of 50 GB")).toBeVisible()
        expect(row("Sara").getByText(/^\d+ days left$/)).toBeVisible()
        expect(row("Sara").getByRole("switch", { name: "Sara can connect" })).toBeChecked()
        expect(row("Sara").getByRole("button", { name: "QR code for Sara" })).toHaveTextContent("QR code")
        await user.click(row("Sara").getByRole("button", { name: "Edit Sara" }))
        expect(await screen.findByRole("dialog", { name: "Edit Sara" })).toBeVisible()
    })
})

describe("adding a person", () => {
    it("wants a name, then shows the code at once", async () => {
        const { user, click, sent } = await press("Add a person", viewOn)
        await click("Add and show the code")
        expect(field("Name")).toHaveAccessibleDescription("Type a name.")
        await user.type(field("Name"), "  Nima ")
        await click("Add and show the code")
        expect(await screen.findByRole("img", { name: "QR code for Nima" })).toBeVisible()
        expect(sent("POST /home-vpn/people")).toEqual([{ name: "Nima" }])
        expect(toast.success).toHaveBeenCalledWith("Nima was added")
        // the code came with the answer
        expect(sent("GET /home-vpn/people/10/link")).toHaveLength(0)
    })

    it("can set a limit and an end date", async () => {
        const { user, click, sent } = await press("Add a person")
        await user.type(field("Name"), "Nima")
        await user.type(field("Traffic limit"), "abc")
        await click("Add and show the code")
        expect(field("Traffic limit")).toHaveAccessibleDescription("Type a number of gigabytes above zero, or leave it empty.")
        await user.clear(field("Traffic limit"))
        await user.type(field("Traffic limit"), "۲۰")
        await click("+30 days")
        await click("Add and show the code")
        await screen.findByRole("img", { name: "QR code for Nima" })
        expect(sent("POST /home-vpn/people")).toEqual([{ name: "Nima", limit_bytes: 20 * GB, ends_at: endOfDay(extendDay("", { days: 30 })) }])
    })

    it("keeps what was typed when it is refused", async () => {
        const { user, click } = await press("Add a person", viewOn, { "POST /home-vpn/people": new ApiError("There is a Nima already.", undefined, 409) })
        await user.type(field("Name"), "Nima")
        await click("Add and show the code")
        await waitFor(() => expect(field("Name")).toHaveAccessibleDescription(/There is a Nima already/))
        expect(field("Name")).toHaveValue("Nima")
        expect(toast.error).toHaveBeenCalled()
    })

    it("says at the date what is wrong with the date", async () => {
        const verdicts = [{ rule: "setup_vpn_server", level: "reject", field: "ends_at", message: "Pick a day that has not passed yet." }]
        const { user, click } = await press("Add a person", viewOn, { "POST /home-vpn/people": new ApiError("some answers need to change first", undefined, 400, { verdicts }) })
        await user.type(field("Name"), "Nima")
        await click("+7 days")
        await click("Add and show the code")
        await waitFor(() => expect(dialog().getByRole("button", { name: /^End date: / })).toHaveAccessibleDescription(/has not passed yet/))
        expect(field("Name")).toBeValid()
    })
})

describe("editing a person", () => {
    it("saves only what changed", async () => {
        const { user, click, sent } = await press("Edit Sara")
        await click("+20 GB")
        expect(field("Limit")).toHaveValue("70")
        await click("+30 days")
        await click("Save")
        await gone()
        const ends_at = endOfDay(extendDay(dayOf(sara.ends_at!), { days: 30 }))
        expect(sent(PATCH)).toEqual([{ limit_bytes: 70 * GB, ends_at }])
        expect(toast.success).toHaveBeenCalledWith("Sara was saved")

        await user.click(screen.getByRole("button", { name: "Edit Sara" }))
        await user.clear(field("Name"))
        await user.type(field("Name"), "Sarah")
        await user.click(dialog().getByRole("button", { name: "Save" }))
        await gone()
        expect(sent(PATCH)[1]).toEqual({ name: "Sarah" })
    })

    it("takes every change back, and then asks nothing", async () => {
        const { click, sent } = await press("Edit Sara")
        await click("+10 GB")
        await click("Undo, back to 50 GB")
        expect(field("Limit")).toHaveValue("50")
        await click("Reset usage")
        expect(dialog().getByText("Used 0 GB of 50 GB")).toBeVisible()
        await click("Undo, back to 21 GB")
        await click("No end date")
        await click("No end date")
        await click("Save")
        await gone()
        expect(sent(PATCH)).toHaveLength(0)
    })

    it("resets the usage", async () => {
        const { click, sent } = await press("Edit Sara")
        await click("Reset usage")
        await click("Save")
        await gone()
        expect(sent(PATCH)).toEqual([{ reset_used: true }])
        expect(toast.success).toHaveBeenCalledWith("Sara’s usage was reset")
    })

    it("takes the limit and the end away", async () => {
        const { click, sent } = await press("Edit Sara")
        await click("No limit")
        await click("No end date")
        await click("Save")
        await gone()
        expect(sent(PATCH)).toEqual([{ limit_bytes: 0, no_end: true }])
    })

    it("picks the day in the calendar, which closes alone", async () => {
        const { user, sent, click } = await press("Edit Sara")
        const button = dialog().getByRole("button", { name: /^Ends on: / })
        const calendar = () => screen.queryByRole("grid")
        await user.click(button)
        await waitFor(() => expect(document.activeElement).toHaveAttribute("data-day", dayOf(sara.ends_at!)))
        await user.keyboard("{Escape}")
        await waitFor(() => expect(calendar()).not.toBeInTheDocument())
        expect(screen.getByRole("dialog", { name: "Edit Sara" })).toBeVisible()
        await waitFor(() => expect(button).toHaveFocus())

        await user.keyboard("{Enter}")
        await waitFor(() => expect(document.activeElement).toHaveAttribute("data-day"))
        await user.keyboard("{ArrowDown}{Enter}")
        await waitFor(() => expect(calendar()).not.toBeInTheDocument())
        await click("Save")
        await gone()
        expect(sent(PATCH)).toEqual([{ ends_at: endOfDay(extendDay(dayOf(sara.ends_at!), { days: 7 })) }])
    })

    it("doesn't save what can't be right, and stays open when the router refuses", async () => {
        const { user, click, sent } = await press("Edit Sara", viewLimits, { [PATCH]: new ApiError("boom", undefined, 500) })
        await user.clear(field("Name"))
        await user.clear(field("Limit"))
        await user.type(field("Limit"), "0")
        await click("Save")
        expect(field("Name")).toHaveAccessibleDescription("Type a name.")
        expect(field("Limit")).toHaveAccessibleDescription("Type a number of gigabytes above zero, or leave it empty.")
        expect(sent(PATCH)).toHaveLength(0)

        await user.type(field("Name"), "Sara")
        await user.type(field("Limit"), "{Backspace}20")
        expect(field("Limit")).toHaveAccessibleDescription("Already used 21 GB, so this stops them once you save.")
        await click("Save")
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
        expect(field("Limit")).toHaveValue("20")
    })

    it("removes somebody only after another question", async () => {
        let view: HomeVPNView = viewLimits
        let answer: unknown = new ApiError("boom", undefined, 500)
        const { click, sent } = await press("Edit Sara", () => view, { "DELETE /home-vpn/people/7": () => answer })
        await click("Remove Sara")
        expect(await screen.findByRole("dialog", { name: "Remove Sara?" })).toBeVisible()
        await click("Cancel")
        expect(await screen.findByRole("dialog", { name: "Edit Sara" })).toBeVisible()
        expect(sent("DELETE /home-vpn/people/7")).toHaveLength(0)

        await click("Remove Sara")
        await screen.findByRole("dialog", { name: "Remove Sara?" })
        await click("Remove Sara")
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("That didn’t work", { description: "boom" }))
        expect(screen.getByRole("dialog", { name: "Remove Sara?" })).toBeVisible()

        view = { ...viewLimits, people: limited.slice(1) }
        answer = new Response(null, { status: 204 })
        await click("Remove Sara")
        await gone()
        expect(toast.success).toHaveBeenCalledWith("Sara was removed")
        await waitFor(() => expect(screen.queryByText("Sara", { selector: "bdi" })).not.toBeInTheDocument())
    })
})

describe("switching a person", () => {
    it("off, and on again", async () => {
        const { user, sent } = await open(viewLimits, { "PUT /home-vpn/people/11": { ...omid, on: true } })
        await user.click(await screen.findByRole("switch", { name: "Sara can connect" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Sara can’t connect now"))
        expect(sent("PUT /home-vpn/people/7")).toEqual([{ on: false }])
        await user.click(screen.getByRole("switch", { name: "Omid can connect" }))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Omid can connect again"))
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    })

    it("on past a limit that is reached asks for a new one first", async () => {
        const full = { stopped: "limit" as const, used_bytes: 20 * GB }
        let after: Partial<HomeVPNPerson> = full
        const { user, sent } = await open(withOmid(full), {
            "PATCH /home-vpn/people/11": () => ({ ...omid, ...after }), "PUT /home-vpn/people/11": { ...omid, on: true },
        })
        const turn = async () => {
            await user.click(await screen.findByRole("switch", { name: "Omid can connect" }))
            return screen.findByRole("dialog", { name: "Edit Omid" })
        }
        await turn()
        expect(dialog().getByText("Stopped: used all of the 20 GB")).toBeVisible()
        await user.click(dialog().getByRole("button", { name: "Save" }))
        expect(dialog().getByRole("alert")).toHaveTextContent("Raise the limit or reset the usage to let them in again.")
        expect(sent("PATCH /home-vpn/people/11")).toHaveLength(0)
        // The name alone lets nobody in.
        await user.type(field("Name"), "!")
        await user.click(dialog().getByRole("button", { name: "Save" }))
        await gone()
        expect(sent("PUT /home-vpn/people/11")).toHaveLength(0)

        after = { stopped: "", limit_bytes: 30 * GB }
        await turn()
        await user.click(dialog().getByRole("button", { name: "+10 GB" }))
        expect(dialog().getByText("Omid can connect again once you save.")).toBeVisible()
        await user.click(dialog().getByRole("button", { name: "Save" }))
        await gone()
        expect(sent("PATCH /home-vpn/people/11")).toEqual([{ name: "Omid!" }, { limit_bytes: 30 * GB }])
        await waitFor(() => expect(sent("PUT /home-vpn/people/11")).toEqual([{ on: true }]))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Omid can connect again"))
    })
})

describe("switching on after the last day", () => {
    it("asks for another day", async () => {
        const { user, sent } = await open(withOmid({ stopped: "ended", ends_at: "2026-01-01T20:29:59Z" }))
        await user.click(await screen.findByRole("switch", { name: "Omid can connect" }))
        await screen.findByRole("dialog", { name: "Edit Omid" })
        await user.click(dialog().getByRole("button", { name: "Save" }))
        expect(dialog().getByRole("alert")).toHaveTextContent("Pick a day that has not passed yet.")
        expect(sent("PATCH /home-vpn/people/11")).toHaveLength(0)
    })
})

describe("sharing a link", () => {
    it("shows the code, the whole link when asked, and copies it", async () => {
        vi.stubGlobal("isSecureContext", true)
        const { click, sent } = await press("QR code for Sara")
        expect(await screen.findByRole("img", { name: "QR code for Sara" })).toBeVisible()
        expect(sent("GET /home-vpn/people/7/link")).toHaveLength(1)
        const show = () => dialog().getByRole("button", { name: /^(Show|Hide)$/ })
        expect(show()).toHaveAttribute("aria-expanded", "false")
        await click("Show")
        expect(show()).toHaveAttribute("aria-expanded", "true")
        await click("Hide")
        expect(dialog().getByText(personLink.link)).toHaveClass("truncate")
        // user-event brings a clipboard of its own
        const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue()
        await click("Copy link")
        expect(copied).toHaveBeenCalledWith(personLink.link)
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Link copied"))
    })

    it("can be asked for again when it can't be read", async () => {
        let answer: unknown = new ApiError("boom", undefined, 500)
        const { click } = await press("QR code for Sara", viewOn, { "GET /home-vpn/people/7/link": () => answer })
        expect(await screen.findByText(/The code can’t be read\..*boom/)).toBeVisible()
        expect(dialog().getByRole("button", { name: "Copy link" })).toBeDisabled()
        answer = personLink
        await click("Try again")
        expect(await screen.findByRole("img", { name: "QR code for Sara" })).toBeVisible()
    })

    it("saves the code as a picture, or says that it can't", async () => {
        const { click } = await press("QR code for Sara")
        await screen.findByRole("img", { name: "QR code for Sara" })
        // jsdom draws nothing
        const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null)
        await click("Save QR image")
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The image couldn’t be made"))

        const drawn: string[] = []
        vi.stubGlobal("Path2D", class { constructor(d: string) { drawn.push(d) } })
        context.mockReturnValue({ fillRect() {}, setTransform() {}, fill() {} } as never)
        vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["png"])))
        URL.createObjectURL = vi.fn(() => "blob:code")
        URL.revokeObjectURL = vi.fn()
        const names: string[] = []
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
        await click("Save QR image")
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith("QR image saved"))
        expect(names).toEqual(["Sara - VPN.png"])
        // The dark cells, not the white square behind them.
        expect(drawn[0].length).toBeGreaterThan(500)
    })

    it("is replaced only after another question, and shows the new one", async () => {
        const { click, sent } = await press("QR code for Sara")
        await screen.findByRole("img", { name: "QR code for Sara" })
        await click("Replace this link…")
        expect(await screen.findByRole("dialog", { name: "Replace Sara’s link?" })).toBeVisible()
        expect(dialog().queryByText(/under Subscriptions/)).not.toBeInTheDocument()
        await click("Cancel")
        expect(sent("POST /home-vpn/people/7/new-link")).toHaveLength(0)
        await click("Replace this link…")
        await click("Replace link")
        expect(await screen.findByText(/^vless:.*000000000077@/)).toBeVisible()
        expect(screen.getByRole("dialog", { name: "Share Sara’s link" })).toBeVisible()
        expect(toast.success).toHaveBeenCalledWith("Sara has a new link")
    })

    it.each<[string, HomeVPNPerson]>([["off", omid], ["stopped", reza]])("can't be replaced for somebody who is %s", async (_, p) => {
        await press(`QR code for ${p.name}`, viewLimits, { [`GET /home-vpn/people/${p.subscription_id}/link`]: personLink })
        await screen.findByRole("img", { name: `QR code for ${p.name}` })
        expect(dialog().getByRole("button", { name: "Replace this link…" })).toBeDisabled()
        expect(dialog().getByText(`The link can only be replaced while ${p.name} can connect.`)).toBeVisible()
        expect(dialog().getByRole("button", { name: "Copy link" })).toBeEnabled()
    })
})

it("is all in Persian, with no English left over", async () => {
    await i18n.changeLanguage("fa")
    const { user } = await open(withOmid({ stopped: "ended", ends_at: "2026-12-20T20:29:59Z" }))
    const english = (el: HTMLElement) => {
        const said = [el.textContent, ...[...el.querySelectorAll("[aria-label],[title],[placeholder]")].flatMap((e) => ["aria-label", "title", "placeholder"].map((a) => e.getAttribute(a)))].join(" ")
        return said.replace(/vless:\S+|VPN|QR|GB|Sara|Omid|v2ray(NG|N)|Streisand|V2Box|Android|iPhone/g, "").match(/[A-Za-z]{2,}|[۰-۹]|\u200c/g)
    }
    const seen = async (button: RegExp) => {
        await user.click(await screen.findByRole("button", { name: button }))
        const box = await screen.findByRole("dialog")
        expect(english(box), String(button)).toBeNull()
        return box
    }
    await screen.findByText("Sara", { selector: "bdi" })
    expect(english(screen.getByText("Sara", { selector: "bdi" }).closest("section")!)).toBeNull()
    await seen(/^ویرایش Omid/)
    await user.click(dialog().getByRole("button", { name: /^پایان در/ }))
    expect(english((await screen.findByRole("grid")).parentElement!)).toBeNull()
    expect(screen.getByRole("grid")).toHaveAccessibleName("دی 1405")
    await user.keyboard("{Escape}{Escape}")
    await gone()
    await seen(/^افزودن یک نفر/)
    await user.keyboard("{Escape}")
    await gone()
    await seen(/^کد QR.* Sara/)
    await screen.findByText(/^vless:/)
    expect(english(screen.getByRole("dialog"))).toBeNull()
})
