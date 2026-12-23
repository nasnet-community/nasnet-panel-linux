import { lazy } from "react"
import { useLocation } from "react-router"
import { useMode } from "@/lib/queries"
import { LocalNodeRedirect } from "./local-node-redirect"

const ServerPage = lazy(() => import("@/pages/server"))

/** `/server`: the VPN server's own page in Easy, else the built-in node. A link with a tab always means the node. */
export function ServerRoute() {
    const { search } = useLocation()
    const { role, mode } = useMode()
    const easy = role === "server" && mode === "easy" && !new URLSearchParams(search).has("tab")
    return easy ? <ServerPage /> : <LocalNodeRedirect />
}
