import { animate, type MotionValue } from "framer-motion"

const SPRING = { type: "spring", stiffness: 300, damping: 30 } as const

/** Lets a swiped row go to its place. With reduced motion it is there at once. */
export function settle(x: MotionValue<number>, to: number) {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) x.jump(to)
    else animate(x, to, SPRING)
}
