import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fakeMotion } from "@/components/motion/__tests__/fake"
import { Columns } from "../columns"
import { Lane } from "../lane"

const COLUMNS = [[1, 2], [4, 0], [0, 0], [2, 1]].map((values, i) => ({ id: String(i), title: `Hour ${i}`, values }))
const chart = (columns = COLUMNS, grow = false) => (
    <Columns
        grow={grow}
        label="Traffic by the hour" empty="Nothing yet" columns={columns} series={[{ name: "Foreign", color: "blue" }, { name: "Domestic", color: "grey" }]}
        ticks={[{ value: 2, label: "2 GB" }, { value: 4, label: "4 GB" }]} axis={[{ at: 0, label: "00:00" }]} format={(n) => `${n} GB`} peak={(n) => `${n} GB`} total="in all"
    />
)

describe("Columns", () => {
    it("tells every value without the picture", () => {
        render(chart())
        expect(screen.getByRole("group", { name: "Traffic by the hour" })).toBeInTheDocument()
        expect(screen.getByRole("button", { name: "Hour 0: 3 GB, Foreign 1 GB, Domestic 2 GB" })).toBeInTheDocument()
    })

    it("takes one Tab stop, on the highest column, and moves with the keys", () => {
        render(chart())
        const [first, second, , last] = screen.getAllByRole("button")
        expect(screen.getAllByRole("button").filter((b) => b.tabIndex === 0)).toEqual([second])
        act(() => second.focus())
        fireEvent.keyDown(second, { key: "ArrowLeft" })
        expect(first).toHaveFocus()
        fireEvent.keyDown(first, { key: "ArrowLeft" })
        expect(first).toHaveFocus()
        fireEvent.keyDown(first, { key: "End" })
        expect(last).toHaveFocus()
        expect(last.tabIndex).toBe(0)
    })

    it("shows the values of the column in focus, and Escape puts them away", () => {
        render(chart())
        const [first] = screen.getAllByRole("button")
        fireEvent.focus(first)
        expect(screen.getByText("in all")).toBeInTheDocument()
        fireEvent.keyDown(first, { key: "Escape" })
        expect(screen.queryByText("in all")).not.toBeInTheDocument()
    })

    it("shows them under a finger, and puts them away with a tap elsewhere", () => {
        render(chart())
        const plot = screen.getAllByRole("button")[0].parentElement!
        plot.getBoundingClientRect = () => ({ left: 0, width: 400 }) as DOMRect
        fireEvent.pointerDown(plot, { clientX: 350, pointerType: "touch" })
        expect(screen.getByText("Hour 3")).toBeInTheDocument()
        fireEvent.pointerDown(document.body)
        expect(screen.queryByText("Hour 3")).not.toBeInTheDocument()
    })

    it("draws no part for nothing, and says so when there is nothing at all", () => {
        const { container, rerender } = render(chart())
        expect(container.querySelectorAll("[data-part]")).toHaveLength(5)
        rerender(chart(COLUMNS.map((c) => ({ ...c, values: [0, 0] }))))
        expect(screen.getByText("Nothing yet")).toBeInTheDocument()
        expect(screen.getByRole("group", { name: "Nothing yet" })).toBeInTheDocument()
    })
})

describe("Columns that change", () => {
    let motion: ReturnType<typeof fakeMotion>
    // as high as the style says, on a plot of 100
    const high = (el: HTMLElement) => parseFloat(el.style.height) || 0
    beforeEach(() => {
        motion = fakeMotion()
        vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return high(this) })
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) { return { height: high(this as HTMLElement) } as DOMRect })
    })
    afterEach(() => {
        motion.stop()
        vi.restoreAllMocks()
    })

    it("grow only when their data has just come", () => {
        const { container, unmount } = render(chart(COLUMNS, true))
        expect(container.querySelectorAll(".mo-grow")).toHaveLength(3)
        unmount()
        expect(render(chart()).container.querySelectorAll(".mo-grow")).toHaveLength(0)
    })

    it("go from the old height to the new one, and the others stay", () => {
        const { container, rerender } = render(chart())
        rerender(chart(COLUMNS.map((c, i) => (i === 0 ? { ...c, values: [1, 0.5] } : c))))
        expect(motion.played.map((p) => p.el)).toEqual([container.querySelector("[data-bar='0']")])
        expect(motion.played[0].frames[0].transform).toBe("scaleY(2)")
    })

    it("stay still when nothing new came", () => {
        const { rerender } = render(chart())
        rerender(chart(COLUMNS.map((c) => ({ ...c }))))
        expect(motion.played).toHaveLength(0)
    })
})

describe("Lane", () => {
    it("reads as one sentence for each break", () => {
        const cut = { from: 0.1, to: 0.2, label: "Blocked for 2 minutes at 03:12", short: "2 min" }
        const { container } = render(<Lane label="Foreign sites" data={{ runs: [[0, 0.1], [0.2, 0.9]], cuts: [cut], labelled: [cut], spoken: cut.label }} />)
        expect(screen.getByRole("img", { name: "Foreign sites: Blocked for 2 minutes at 03:12" })).toBeInTheDocument()
        expect(container.querySelectorAll("[data-run]")).toHaveLength(2)
    })
})
