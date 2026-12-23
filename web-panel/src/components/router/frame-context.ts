import { createContext, useContext } from "react"

export interface FrameValue {
    /** Where the panel also answers, for keeping a change that moved it. */
    altOrigin: string
    /** A change waits to be kept, so the next one must wait too. */
    armed: boolean
    /** Hides the undo bar while a dialog shows its own countdown. Returns the release. */
    hold: () => () => void
}

export const FrameContext = createContext<FrameValue>({ altOrigin: "", armed: false, hold: () => () => {} })

export const useFrame = () => useContext(FrameContext)
