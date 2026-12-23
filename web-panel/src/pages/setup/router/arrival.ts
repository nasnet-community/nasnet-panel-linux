import { createContext } from "react"

/** Says whether a screen just replaced another one, so the focus moves then and not on a redraw. */
export const ArrivalContext = createContext<(screen: string) => boolean>(() => false)
