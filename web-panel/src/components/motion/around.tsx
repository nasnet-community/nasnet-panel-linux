import { Component, type ReactNode } from "react"
import { still } from "./motion"

interface AroundProps<T> {
    /** Only a change of this is looked at. */
    on: T
    /** Runs while the page is still the old one. What it returns runs right after React has changed it. */
    before: (was: T) => (() => void) | void
    children?: ReactNode
}

/** A class because hooks can't see the page before it changes. */
export class Around<T> extends Component<AroundProps<T>> {
    getSnapshotBeforeUpdate(was: AroundProps<T>) {
        return Object.is(was.on, this.props.on) || still() ? null : this.props.before(was.on) ?? null
    }
    componentDidUpdate(_props: AroundProps<T>, _state: unknown, after: (() => void) | null) {
        after?.()
    }
    render() {
        return this.props.children
    }
}
