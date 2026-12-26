import { Navigate, useLocation } from "react-router"

const TABS: Record<string, { pathname: string; hash?: string }> = {
    ports: { pathname: "/wan" },
    lan: { pathname: "/lan" },
    wifi: { pathname: "/wifi" },
    vpn: { pathname: "/wan", hash: "#vpn" },
    forwards: { pathname: "/lan", hash: "#forwards" },
}

/** The old Router page's address: each of its tabs is a page of its own now. */
export function RouterRedirect() {
    const { search } = useLocation()
    const params = new URLSearchParams(search)
    const to = TABS[params.get("tab") ?? ""] ?? TABS.ports
    params.delete("tab")
    return <Navigate to={{ ...to, search: params.toString() }} replace />
}

/** The VPN page is a part of WAN now. /vpn?add=1 still opens the dialog there. */
export function VpnRedirect() {
    const { search } = useLocation()
    const params = new URLSearchParams(search)
    if (params.has("add")) params.set("add", "vpn")
    return <Navigate to={{ pathname: "/wan", search: params.toString(), hash: "#vpn" }} replace />
}
