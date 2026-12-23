import { Navigate, Outlet, useLocation } from "react-router"
import { PageSpinner } from "@/components/ui/page-spinner"
import { useMode, useSetup } from "@/lib/queries"

/** What the login page leaves in the address's state. */
export interface AfterLogin {
    afterLogin?: boolean
}

/**
 * Leads a panel that isn't set up to its wizard, from the dashboard or right
 * after login. /setup is outside this gate, so it can't send anyone in circles.
 */
export function SetupGate() {
    const { pathname, state } = useLocation()
    const { known } = useMode()
    const { data, isFetching } = useSetup()

    // Without this the tabs of the wrong mode show for a moment.
    if (!known) return <PageSpinner />

    const entry = pathname === "/dashboard" || (state as AfterLogin | null)?.afterLogin
    const unfinished = data?.wizard === "not_started" || data?.wizard === "in_progress"
    if (entry && unfinished) {
        // The wizard may have ended a second ago; wait for the fresh answer.
        return isFetching ? <PageSpinner /> : <Navigate to="/setup" replace />
    }
    return <Outlet />
}
