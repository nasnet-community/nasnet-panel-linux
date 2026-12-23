import { render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { fakeMotion } from "@/components/motion/__tests__/fake"
import { StepList } from "../step-list"

let motion: ReturnType<typeof fakeMotion>
beforeEach(() => { motion = fakeMotion() })
afterEach(() => {
    motion.stop()
    vi.restoreAllMocks()
})

const steps = ["Choose", "WAN", "Review"].map((name) => ({ id: name, name }))
const list = (current: number, count?: string) => <StepList steps={steps} current={current} label="Setup steps" done="done" count={count} />
const looks = () => [...document.querySelectorAll("[data-state]")].map((el) => el.getAttribute("data-state"))

it("says which steps are behind, open and ahead", () => {
    const { rerender } = render(list(1, "2 of 3"))
    expect(looks()).toEqual(["done", "on", "todo"])
    expect(screen.getByLabelText("done").closest("li")).toHaveTextContent("Choose")
    expect(document.querySelector("[aria-current=step]")).toHaveTextContent("WAN")
    rerender(list(3))
    expect(looks()).toEqual(["done", "done", "done"])
    expect(document.querySelector("[aria-current]")).toBeNull()
})

it("draws the check of the step that was just finished, and of no other", () => {
    const { rerender } = render(list(1))
    expect(motion.played).toHaveLength(0)
    rerender(list(2))
    const drawn = motion.played.filter((p) => "strokeDashoffset" in p.frames[0]).map((p) => p.el.closest("li")?.lastElementChild?.textContent)
    expect(drawn).toEqual(["WAN"])
})

it("tells phones the step in words, and leaves when there is nothing to count", () => {
    const { rerender } = render(list(1, "2 of 3"))
    expect(screen.getByText("2 of 3")).toBeInTheDocument()
    rerender(list(3))
    expect(document.querySelector("nav > div:not([data-ghost])")).toBeNull()
})
