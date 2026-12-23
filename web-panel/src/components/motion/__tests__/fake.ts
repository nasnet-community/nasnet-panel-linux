import { vi } from "vitest"

export interface Played {
    el: Element
    frames: Keyframe[]
    delay: number
    pace: number
    ease: string
}

/** jsdom plays nothing. This writes down what would play, and end() lets all of it be over. */
export function fakeMotion() {
    const played: Played[] = []
    let running: { el: Element; animation: Animation }[] = []
    const over = (a: Animation, how: "onfinish" | "oncancel") => {
        running = running.filter((r) => r.animation !== a)
        a[how]?.({} as AnimationPlaybackEvent)
    }
    Object.assign(Element.prototype, {
        animate(this: Element, frames: Keyframe[], o: KeyframeAnimationOptions) {
            played.push({ el: this, frames, delay: o.delay ?? 0, pace: o.duration as number, ease: String(o.easing) })
            const animation = { currentTime: 0, onfinish: null, oncancel: null, effect: { target: this, getComputedTiming: () => ({ endTime: 1 }) } } as unknown as Animation
            animation.cancel = () => over(animation, "oncancel")
            running.push({ el: this, animation })
            return animation
        },
        getAnimations(this: Element, o?: GetAnimationsOptions) {
            return running.filter((r) => r.el === this || (o?.subtree && this.contains(r.el))).map((r) => r.animation)
        },
    })
    Object.assign(SVGElement.prototype, { getTotalLength: () => 100 })
    vi.stubGlobal("CSS", { supports: () => false })
    return {
        played,
        of: (el: Element | null) => played.filter((p) => p.el === el),
        end: () => { for (const { animation } of [...running]) over(animation, "onfinish") },
        stop: () => {
            for (const name of ["animate", "getAnimations"]) Reflect.deleteProperty(Element.prototype, name)
            Reflect.deleteProperty(SVGElement.prototype, "getTotalLength")
            vi.unstubAllGlobals()
        },
    }
}

export const ghosts = () => [...document.querySelectorAll("[data-ghost]")]
export const lessMotion = () => vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query.includes("reduce"), media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList)
