/// <reference types="node" />
import { readFileSync } from "node:fs"
import { useRef, type ReactElement } from "react"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Drain, Late, Loaded, Reveal, Rows, SameStep, Step, Swap, TabStrip, useAsleep, useMoment } from ".."
import { fakeMotion, ghosts, lessMotion } from "./fake"

let motion: ReturnType<typeof fakeMotion>
beforeEach(() => { motion = fakeMotion() })
afterEach(() => {
    motion.stop()
    vi.restoreAllMocks()
    vi.useRealTimers()
})

const word = (state: string) => <Swap on={state} room={["Checking", "Working"]}>{state}</Swap>
const field = (open: boolean) => <Reveal open={open}><button>More</button></Reveal>
const list = (rows: string[], instant?: string) => <Rows on={rows.join()} instant={instant}>{rows.map((r) => <li key={r}><button>{r}</button></li>)}</Rows>
const tabs = (all: string[], active: string, instant?: string) => (
    <TabStrip active={active} tabs={all.join()} instant={instant}><nav>{all.map((x) => <a key={x} href={`/${x}`} data-active={x === active || undefined}>{x}</a>)}</nav></TabStrip>
)
const screens = [
    <section><h1 id="title">Lines</h1><input type="radio" name="line" defaultChecked aria-label="Fiber" /></section>,
    <section><h1 id="title">Wi-Fi</h1><input type="radio" name="line" defaultChecked aria-label="Cable" /></section>,
]
const step = (at: number, dir: "ltr" | "rtl" = "ltr") => <Step id={String(at)} at={at} style={{ direction: dir }}>{screens[at]}</Step>

const PAIRS: [string, ReactElement, ReactElement][] = [
    ["Swap", word("Checking"), word("Working")],
    ["Reveal", field(true), field(false)],
    ["Rows", list(["a", "b"]), list(["b"])],
    ["TabStrip", tabs(["WAN", "Nodes"], "Nodes"), tabs(["WAN"], "WAN")],
    ["Step", step(0), step(1)],
]

describe.each(PAIRS)("%s", (_, first, second) => {
    it("is simply there the first time", () => {
        render(first)
        expect(motion.played).toHaveLength(0)
    })

    it("lets it leave from its place in the box, also when the page scrolls meanwhile", () => {
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
            const box = document.body.textContent?.includes("Two") ? 40 : 100
            return { left: 0, top: this.matches(".mo-swap") ? box : box + 30, width: 80, height: 20 } as DOMRect
        })
        const { rerender } = render(<Swap on="a">One</Swap>)
        rerender(<Swap on="b">Two</Swap>)
        expect(ghosts()[0]).toHaveStyle({ top: "30px" })
    })

    it("keeps what leaves only as a picture that nobody can reach, and only for a moment", () => {
        const { rerender } = render(first)
        rerender(second)
        expect(ghosts().length).toBeGreaterThan(0)
        for (const g of ghosts()) {
            expect(g).toHaveAttribute("aria-hidden", "true")
            expect(g).toHaveAttribute("inert")
        }
        act(motion.end)
        expect(document.querySelectorAll("[data-ghost],[data-mark]")).toHaveLength(0)
    })

    it("is safe to change again while it moves", () => {
        const { rerender } = render(first)
        for (const ui of [second, first, second, first]) rerender(ui)
        act(motion.end)
        const { container } = render(first)
        expect(document.body.firstElementChild!.innerHTML).toBe(container.innerHTML)
    })

    it("just changes with less motion", () => {
        lessMotion()
        const { rerender } = render(first)
        rerender(second)
        expect(motion.played).toHaveLength(0)
        expect(ghosts()).toHaveLength(0)
    })

    it("just changes in a tab nobody sees", () => {
        vi.spyOn(document, "hidden", "get").mockReturnValue(true)
        const { rerender } = render(first)
        rerender(second)
        expect(motion.played).toHaveLength(0)
    })
})

describe("Swap", () => {
    it("lets a number change silently", () => {
        const { rerender } = render(<Swap on="speed">12 Mb/s</Swap>)
        rerender(<Swap on="speed">13 Mb/s</Swap>)
        expect(screen.getByText("13 Mb/s")).toBeInTheDocument()
        expect(motion.played).toHaveLength(0)
    })

    it("holds the room for the longest word without saying it", () => {
        const { container } = render(word("Checking"))
        expect(container.textContent).toBe("Checking")
        expect(container.querySelectorAll("[data-word]")).toHaveLength(2)
    })

    it("draws the lines of a check", () => {
        const icon = (done: boolean) => <Swap on={done} drawn={done}>{done ? <svg data-testid="check"><path d="M0 0V9" /></svg> : "wait"}</Swap>
        const { rerender } = render(icon(false))
        rerender(icon(true))
        expect(motion.of(screen.getByTestId("check").querySelector("path"))[0].frames[0]).toHaveProperty("strokeDashoffset")
    })
})

describe("Reveal", () => {
    it("has its content ready at once, and gone at once", () => {
        const { rerender } = render(field(false))
        expect(screen.queryByRole("button")).not.toBeInTheDocument()
        rerender(field(true))
        screen.getByRole("button", { name: "More" }).focus()
        expect(screen.getByRole("button", { name: "More" })).toHaveFocus()
        rerender(field(false))
        expect(screen.queryByRole("button")).not.toBeInTheDocument()
    })
})

describe("Step", () => {
    const from = () => motion.of(screen.getByRole("heading"))[0].frames[0].translate

    it("comes from where the person is going", () => {
        const { rerender } = render(step(0))
        rerender(step(1))
        expect(from()).toBe("16px")
        motion.played.length = 0
        rerender(step(0))
        expect(from()).toBe("-16px")
    })

    it("mirrors that right to left", () => {
        const { rerender } = render(step(0, "rtl"))
        rerender(step(1, "rtl"))
        expect(from()).toBe("-16px")
    })

    it("leaves the new screen alone: its choice, its title, its place for focus", () => {
        const { rerender } = render(step(0))
        rerender(step(1))
        expect(screen.getByRole("radio", { name: "Cable" })).toBeChecked()
        // a browser would switch it off for a twin of the same name, jsdom doesn't
        expect(ghosts()[0].querySelector("input")).not.toHaveAttribute("name")
        expect(document.querySelectorAll("#title")).toHaveLength(1)
        expect(document.getElementById("title")).toHaveTextContent("Wi-Fi")
    })

    it.each([["fixed to the window", { style: { position: "fixed" } }], ["marked as pinned", { "data-pinned": "" }]] as const)("leaves the row of buttons where it is when it is %s", (_, props) => {
        const bar = (at: number) => <Step id={String(at)} at={at}><form><p>{`Step ${at}`}</p><div data-testid="bar" {...props}>Next</div></form></Step>
        const { rerender } = render(bar(0))
        rerender(bar(1))
        expect(screen.getAllByTestId("bar")).toHaveLength(1)
        expect(motion.of(screen.getByTestId("bar"))).toEqual([])
        expect(motion.of(screen.getByText("Step 1", { ignore: "[data-ghost] *" }))).toHaveLength(1)
    })

    it("only fades when the same screen becomes another one by itself", () => {
        const Search = ({ found }: { found: boolean }) => {
            const form = useRef<HTMLFormElement>(null)
            return <Step id="wan" at={1}><SameStep id={String(found)} of={form}><form ref={form}><p>{found ? "Found" : "Looking"}</p></form></SameStep></Step>
        }
        const { rerender } = render(<Search found={false} />)
        rerender(<Search found />)
        expect(ghosts()).toHaveLength(1)
        expect(ghosts()[0]).toHaveTextContent("Looking")
        expect(motion.of(screen.getByText("Found"))[0].frames[0]).toEqual({ opacity: 0, translate: "0px" })
        motion.end()
        expect(ghosts()).toEqual([])
    })
})

describe("Rows", () => {
    // every row is 40 high and stands under the ones before it
    beforeEach(() => {
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
            return new DOMRect(0, this.parentElement ? [...this.parentElement.children].indexOf(this) * 40 : 0, 100, 40)
        })
        vi.stubGlobal("DOMRect", class { constructor(public left: number, public top: number, public width: number, public height: number) {} })
    })
    const row = (name: string) => screen.getByRole("button", { name }).parentElement

    it("moves rows that change places", () => {
        const { rerender } = render(list(["a", "b", "c"]))
        rerender(list(["b", "a", "c"]))
        expect(motion.of(row("a"))[0].frames[0].translate).toBe("0px -40px")
        expect(motion.of(row("b"))[0].frames[0].translate).toBe("0px 40px")
        expect(motion.of(row("c"))).toHaveLength(0)
    })

    it("lets the row that goes the farthest pass over the others", () => {
        const { rerender } = render(list(["a", "b", "c"]))
        rerender(list(["c", "a", "b"]))
        const over = ["a", "b", "c"].map((name) => motion.of(row(name))[0].frames[0].zIndex)
        expect(over).toEqual([undefined, undefined, 1])
    })

    it("opens a row in step with the one it replaces", () => {
        const { rerender } = render(list(["a", "b"]))
        rerender(list(["c", "b"]))
        const room = (el: Element | null) => motion.of(el).filter((p) => p.frames[0].overflow === "clip").map(({ pace, ease }) => ({ pace, ease }))
        expect(room(row("c"))).toHaveLength(1)
        expect(room(ghosts()[0])).toEqual(room(row("c")))
    })

    it("closes a row as slowly as another list opens one", () => {
        const pair = (ids: string[]) => <Rows paired on={ids.join()}>{ids.map((id) => <li key={id}>{id}</li>)}</Rows>
        const { rerender } = render(pair(["a", "b"]))
        rerender(pair(["b"]))
        const closing = motion.of(ghosts()[0]).find((p) => p.frames[0].overflow === "clip")!
        rerender(pair(["b", "c"]))
        const opening = motion.of(screen.getByText("c")).find((p) => p.frames[0].overflow === "clip")!
        expect([closing.pace, closing.ease]).toEqual([opening.pace, opening.ease])
    })

    it("sorts and filters at once", () => {
        const { rerender } = render(list(["a", "b", "c"], "name"))
        rerender(list(["c", "b"], "traffic"))
        // a filter that hides nothing doesn't silence the next change
        rerender(list(["c", "b"], "people"))
        rerender(list(["c", "b"], "traffic"))
        expect(motion.played).toHaveLength(0)
        rerender(list(["c", "b", "a"], "traffic"))
        expect(motion.of(row("a")).length).toBeGreaterThan(0)
    })

    it("counts only the rows there are", () => {
        const { rerender } = render(list(["a", "b"]))
        rerender(list(["b"]))
        expect(screen.getAllByRole("listitem")).toHaveLength(1)
    })
})

describe("TabStrip", () => {
    it("keeps tabs that left out of reach at once", () => {
        const { rerender } = render(tabs(["WAN", "Nodes", "Logs"], "WAN"))
        rerender(tabs(["WAN"], "WAN"))
        expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual(["WAN"])
        expect(document.querySelector("[data-mark]")).toBeNull()
    })

    it("makes no entrance when the panel has just learned its tabs", () => {
        const { rerender } = render(tabs(["Home"], "Home", "false"))
        rerender(tabs(["Home", "WAN", "LAN"], "Home", "true"))
        expect(motion.played).toHaveLength(0)
        rerender(tabs(["Home", "WAN", "LAN", "Logs"], "Home", "true"))
        expect(motion.of(screen.getByRole("link", { name: "Logs" })).length).toBeGreaterThan(0)
    })
})

describe("Loaded", () => {
    const page = (ready: boolean) => <Loaded ready={ready} skeleton={<p role="status">Loading</p>}><p>Content</p></Loaded>
    const seen = (opacity: string) => { document.querySelector<HTMLElement>(".mo-late")!.style.opacity = opacity }

    it("gives way to the content when somebody saw it", () => {
        const { rerender } = render(page(false))
        seen("1")
        rerender(page(true))
        expect(motion.played.length).toBeGreaterThan(0)
        expect(screen.queryByRole("status")).not.toBeInTheDocument()
        expect(screen.getByText("Content")).toBeInTheDocument()
    })

    it("flashes nothing when the answer is quick", () => {
        const { rerender } = render(page(false))
        seen("0")
        rerender(page(true))
        expect(motion.played).toHaveLength(0)
        expect(ghosts()).toHaveLength(0)
    })

    it("waits once for two skeletons in a row", () => {
        const now = vi.spyOn(performance, "now").mockReturnValue(1000)
        const { rerender, unmount } = render(<Late key="a" data-testid="wait" />)
        expect(screen.getByTestId("wait").style.animationDelay).toBe("")
        now.mockReturnValue(1150)
        rerender(<Late key="b" data-testid="wait" />)
        expect(screen.getByTestId("wait").style.animationDelay).toBe("50ms")
        now.mockReturnValue(1190)
        rerender(<Late key="c" data-testid="wait" />)
        expect(screen.getByTestId("wait").style.animationDelay).toBe("10ms")
        unmount()
        render(<Late data-testid="wait" />)
        expect(screen.getByTestId("wait").style.animationDelay).toBe("")
    })
})

describe("Drain", () => {
    it("is as long as the seconds it is told, and the last twenty look different", () => {
        const { rerender } = render(<Drain left={90} total={180} data-testid="bar" />)
        const bar = screen.getByTestId("bar")
        expect(bar.style.transform).toBe("scaleX(0.5)")
        expect(bar).not.toHaveAttribute("data-last")
        rerender(<Drain left={18} total={180} data-testid="bar" />)
        expect(bar.style.transform).toBe("scaleX(0.1)")
        expect(bar).toHaveAttribute("data-last")
    })
    it("stays inside its track when the router says more than there was, or less than nothing", () => {
        const { rerender } = render(<Drain left={400} total={180} data-testid="bar" />)
        expect(screen.getByTestId("bar").style.transform).toBe("scaleX(1)")
        rerender(<Drain left={-3} total={180} data-testid="bar" />)
        expect(screen.getByTestId("bar").style.transform).toBe("scaleX(0)")
    })
})

describe("useMoment", () => {
    it("is on for a moment, and a second press starts it over", () => {
        vi.useFakeTimers()
        const Copy = () => { const [on, go] = useMoment(); return <button onClick={go}>{on ? "Copied" : "Copy"}</button> }
        render(<Copy />)
        const press = () => fireEvent.click(screen.getByRole("button"))
        const pass = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
        press()
        pass(1000)
        press()
        pass(1000)
        expect(screen.getByRole("button")).toHaveTextContent("Copied")
        pass(500)
        expect(screen.getByRole("button")).toHaveTextContent("Copy")
        expect(screen.getByRole("button")).not.toHaveTextContent("Copied")
    })
})

describe("useAsleep", () => {
    it("rests off screen and in a hidden tab", () => {
        let tell: (e: { target: Element; isIntersecting: boolean }[]) => void = () => {}
        vi.stubGlobal("IntersectionObserver", class { constructor(f: typeof tell) { tell = f } observe() {} unobserve() {} })
        const Loop = () => <i ref={useAsleep()} data-testid="loop" />
        render(<Loop />)
        const loop = screen.getByTestId("loop")
        expect(loop).not.toHaveAttribute("data-asleep")
        tell([{ target: loop, isIntersecting: false }])
        expect(loop).toHaveAttribute("data-asleep")
        tell([{ target: loop, isIntersecting: true }])
        expect(loop).not.toHaveAttribute("data-asleep")
        vi.spyOn(document, "hidden", "get").mockReturnValue(true)
        fireEvent(document, new Event("visibilitychange"))
        expect(loop).toHaveAttribute("data-asleep")
    })
})

it("has no movement in its styles with less motion", () => {
    const css = readFileSync("src/components/motion/motion.css", "utf8")
    const [usual, less] = css.split("@media (prefers-reduced-motion:reduce)")
    const moving = [...usual.matchAll(/^\.(mo-[a-z]+)\{[^}]*animation:([^}]*)\}/gm)].filter(([, , how]) => !how.includes("mo-appear")).map(([, name]) => name)
    expect(moving).toEqual(["mo-grow"])
    for (const name of [...moving, "mo-drain"]) expect(less).toContain(`.${name}{`)
})

it("stops the design system's loops and slides with less motion", () => {
    const less = readFileSync("src/components/motion/motion.css", "utf8").split("@media (prefers-reduced-motion:reduce)")[1]
    for (const loop of [".animate-spin", ".animate-pulse", ".animate-ping", "[data-slot=spinner]"]) expect(less).toMatch(new RegExp(`${loop.replace(/[.[\]]/g, "\\$&")}[^}]*\\{animation:none`))
    for (const way of ["enter", "exit"]) for (const move of ["translate-x:0", "translate-y:0", "scale:1"]) expect(less).toContain(`--tw-${way}-${move}!important`)
})
