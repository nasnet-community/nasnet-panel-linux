/// <reference types="node" />
import { readFileSync } from "node:fs"
import { act, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it } from "vitest"
import i18n, { resources } from "@/i18n"
import { PhoneScreen, RouterDrawing, ServerDrawing, Shield, type MachineLine, type MachinePort } from ".."

const ports: MachinePort[] = [
    { id: 1, name: "enp1s0", state: "works" },
    { id: 2, name: "enp2s0", state: "cable" },
    { id: 3, name: "enp3s0", state: "dark" },
]
const up: MachineLine[] = [
    { id: "a", port: 1, label: "Home fiber", detail: "192.168.1.34", state: "live", kind: "domestic" },
    { id: "b", port: 2, label: "Starlink", state: "down", kind: "foreign" },
]
const paths = { domestic: { label: "Domestic sites", state: "live" as const }, foreign: { label: "Foreign sites", state: "down" as const } }
const vpn = { state: "down" as const, over: 2, label: "NasNet VPN", detail: "no answer" }

const pictures = (c: HTMLElement) => [...c.querySelectorAll("img")].map((i) => i.getAttribute("src")!)

afterEach(async () => {
    document.documentElement.classList.remove("dark")
    await act(() => i18n.changeLanguage("en"))
})

describe("RouterDrawing", () => {
    it("tells the whole drawing in words", () => {
        render(<RouterDrawing ports={ports} wifi up={up} down={[{ id: "w", port: "wifi", label: "Rahimi Home", state: "live" }]} paths={paths} vpn={vpn} title="Foreign sites don't open" />)
        const text = screen.getByRole("img").getAttribute("aria-label")!
        expect(text).toBe(
            "Foreign sites don't open. Domestic sites: working. Foreign sites: not working. "
            + "NasNet VPN, no answer, over Starlink: not working. "
            + "Home fiber, 192.168.1.34, on port enp1s0: working. Starlink, on port enp2s0: not working. "
            + "Rahimi Home, over Wi-Fi: working. "
            + "Ports: enp1s0 working, enp2s0 cable in, enp3s0 no cable.",
        )
    })

    it("says so when a state isn't known", () => {
        render(<RouterDrawing ports={[{ id: 1, name: "eth0", state: "new" as "dark" }]} wifi={false} up={[{ ...up[0], state: "new" as "live" }]} />)
        const text = screen.getByRole("img").getAttribute("aria-label")!
        expect(text).toContain("on port eth0: not checked yet")
        expect(text).toContain("eth0 not checked yet")
        expect(text).not.toContain(": working")
    })

    it("follows the panel's theme while it is open", async () => {
        const { container } = render(<RouterDrawing ports={ports} wifi />)
        expect(pictures(container).length).toBeGreaterThan(0)
        expect(pictures(container).every((src) => src.includes("-light"))).toBe(true)
        await act(async () => { document.documentElement.classList.add("dark") })
        expect(pictures(container).every((src) => src.includes("-dark"))).toBe(true)
    })

    it("keeps the machine as it is right to left, with Persian words", async () => {
        const left = () => [...document.querySelectorAll<HTMLElement>(".mc-port")].map((p) => [p.textContent, p.style.left])
        const { container } = render(<RouterDrawing ports={ports} wifi up={up} paths={paths} vpn={vpn} />)
        const before = left()
        await act(() => i18n.changeLanguage("fa"))
        expect(left()).toEqual(before)
        expect(container.querySelector(".mc-stage")).toHaveAttribute("dir", "ltr")
        expect(container.querySelector(".mc-pill")).toHaveAttribute("dir", "rtl")
        expect(screen.getByText("این روتر")).toHaveAttribute("dir", "auto")
        expect(screen.getByRole("img").getAttribute("aria-label")).toContain("کار نمی کند")
    })

    it("keeps a cut name whole in its title", () => {
        const name = "Home fiber of the second floor, office side"
        render(<RouterDrawing ports={ports} wifi up={[{ ...up[0], label: name }]} />)
        expect(screen.getByText(name)).toHaveAttribute("title", name)
    })

    describe("with people from outside", () => {
        const words = () => screen.getByRole("img").getAttribute("aria-label")!
        const lines: MachineLine[] = [up[0], { ...up[1], state: "live" }]

        it("tells who comes in and past what", () => {
            render(<RouterDrawing ports={ports} wifi up={lines} paths={paths} title="VPN server is working" away={{ via: "modem", state: "live", count: 2, address: "203.0.113.57" }} />)
            expect(words()).toContain("VPN server is working. People away from home, 2 connected: connected. Your modem, 203.0.113.57, over Home fiber: working. Foreign sites: not working.")
            expect(words()).not.toContain("Domestic sites")
        })

        it("tells what is wrong", () => {
            const { rerender } = render(<RouterDrawing ports={ports} wifi up={lines} away={{ via: "vps", state: "idle", viaState: "down", note: "doesn't answer", address: "192.0.2.45" }} />)
            expect(words()).toContain("People away from home: not connected. VPS in Iran, 192.0.2.45, doesn't answer, over Home fiber: not working.")
            rerender(<RouterDrawing ports={ports} wifi up={lines} away={{ via: "vps", name: "Sara's phone", state: "down", viaState: "live", block: { label: "Provider's firewall", detail: "probably closed" } }} />)
            expect(words()).toContain("Sara's phone: can't connect. VPS in Iran, over Home fiber: working. Provider's firewall, probably closed.")
            rerender(<RouterDrawing ports={ports} wifi up={lines} away={{ via: "modem", state: "live", lost: { name: "Reza and Mina", address: "203.0.113.57", note: "nobody answers here" } }} />)
            expect(words()).toContain("Reza and Mina, 203.0.113.57: nobody answers here.")
        })

        it("doesn't call anybody connected over a line that is down", () => {
            render(<RouterDrawing ports={ports} wifi up={[{ ...up[0], state: "down" }, up[1]]} away={{ via: "direct", state: "live" }} />)
            expect(words()).toContain("People away from home, over Home fiber: not connected.")
        })

        it("counts nobody in words", () => {
            render(<RouterDrawing ports={ports} wifi up={lines} away={{ via: "modem", state: "idle", viaState: "live", count: 0 }} />)
            expect(screen.getByText("nobody connected")).toBeInTheDocument()
        })

        it("stays the same right to left, with Persian words", async () => {
            const { container } = render(<RouterDrawing ports={ports} wifi up={lines} paths={paths} away={{ via: "modem", state: "live", count: 2 }} />)
            const place = () => [...container.querySelectorAll<HTMLElement>(".mc-node")].map((n) => n.style.left)
            const before = place()
            await act(() => i18n.changeLanguage("fa"))
            expect(place()).toEqual(before)
            expect(screen.getByText("افراد بیرون از خانه")).toHaveAttribute("dir", "auto")
            expect(screen.getByText("2 نفر وصل هستند")).toBeInTheDocument()
            expect(words()).toContain("مودم شما")
        })

        it("keeps what is in the code's place usable", () => {
            render(<RouterDrawing ports={ports} wifi up={lines} title="Scan this code" away={{ via: "modem", state: "wait", viaState: "live", name: "Sara's phone", code: { width: 200, height: 200, node: <button>Copy link</button> } }} />)
            expect(screen.getByRole("group")).toHaveAccessibleName(/^Scan this code\. Sara's phone: not connected yet\./)
            expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument()
        })
    })

    it("shows a phone in place of the Wi-Fi's circle", () => {
        render(<RouterDrawing ports={ports} wifi down={[{ id: "w", port: "wifi", label: "Home", state: "idle" }]} screen={() => <PhoneScreen heading="Wi-Fi" networks={["Rahimi Home"]} />} />)
        expect(screen.getByText("Rahimi Home")).toBeInTheDocument()
    })
})

describe("ServerDrawing", () => {
    it("tells the whole drawing in words", () => {
        render(<ServerDrawing address="203.0.113.24" internet={{ state: "live" }} connections={[{ id: "1", name: "VLESS with REALITY" }]} people={[{ id: "s", name: "Sara", detail: "2 devices", state: "live" }]} title="1 person connected" />)
        expect(screen.getByRole("img")).toHaveAccessibleName(
            "1 person connected. Drawing of This server, 203.0.113.24. The internet: working. VLESS with REALITY. Sara, 2 devices: working.",
        )
    })

    it("doesn't call the internet working when nobody said so", () => {
        render(<ServerDrawing people={[]} />)
        expect(screen.getByRole("img").getAttribute("aria-label")).toContain("The internet: not checked yet")
    })

    it("keeps a link inside it usable", () => {
        render(<ServerDrawing slot={{ width: 100, height: 100, label: "Sara", state: "checking", node: <a href="#x">Open</a> }} />)
        expect(screen.getByRole("group")).toBeInTheDocument()
        expect(screen.getByRole("link", { name: "Open" })).toBeInTheDocument()
    })

    it("speaks of several servers one by one", () => {
        render(<ServerDrawing servers={[{ id: "a", name: "Frankfurt", state: "live", people: { label: "4 people", state: "live" } }, { id: "b", name: "Amsterdam", state: "down" }]} />)
        const text = screen.getByRole("img").getAttribute("aria-label")!
        expect(text).toContain("Frankfurt, 4 people: working.")
        expect(text).toContain("Amsterdam: not working.")
    })
})

describe("the parts", () => {
    it("shows a shield with a different sign for each state", () => {
        const icon = (state: "outline" | "working" | "down") => {
            const { container, unmount } = render(<Shield state={state} />)
            const svg = container.querySelector("g svg")!.innerHTML
            unmount()
            return svg
        }
        expect(new Set([icon("outline"), icon("working"), icon("down")]).size).toBe(3)
        expect(render(<Shield state="none" />).container).toBeEmptyDOMElement()
    })

    it("stops everything that moves when less motion is asked for", () => {
        // vitest hands out empty stylesheets, so this reads the file itself
        const css = readFileSync("src/components/machine/machine.css", "utf8")
        const moving = [...css.matchAll(/^([^@{}\n]+)\{[^}]*animation:mc-/gm)].map((m) => m[1])
        const stopped = css.slice(css.indexOf("prefers-reduced-motion"))
        expect(moving.length).toBeGreaterThan(3)
        for (const rule of moving) expect(stopped).toContain(rule)
    })

    it("has the same words in both languages, written the way the panel writes Persian", () => {
        const keys = (o: object, at = ""): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" ? keys(v, `${at}${k}.`) : [at + k]))
        expect(keys(resources.fa.machine)).toEqual(keys(resources.en.machine))
        expect(JSON.stringify(resources.fa.machine)).not.toMatch(/\u200c|\u0654|\u06c0|[\u06f0-\u06f9]/)
    })
})
