import { Navigate, useLocation } from "react-router"

const TABS: Record<string, { pathname: string; hash?: string }> = {
    ports: { pathname: "/wan" },
    lan: { pathname: "/lan" },
    wifi: { pathname: "/wifi" },
    vpn: { pathname: "/vpn" },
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
