import { lazy } from "react"
import { Navigate } from "react-router"
import { PageSpinner } from "@/components/ui/page-spinner"
import { useSetup } from "@/lib/queries"

const RouterSetup = lazy(() => import("./router"))
const ServerSetup = lazy(() => import("./server"))

/** The wizard for what this panel is. */
export default function Setup() {
    const { data, isPending } = useSetup()
    if (data) return data.role === "server" ? <ServerSetup /> : <RouterSetup />
    if (isPending) return <PageSpinner />
    // An older backend has no wizard.
    return <Navigate to="/dashboard" replace />
}
