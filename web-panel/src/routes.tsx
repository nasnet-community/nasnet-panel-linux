import { createBrowserRouter, Navigate, useLocation } from "react-router"
import { lazy } from "react"
import { getApiBaseUrl } from "@/lib/config"
import { AuthGuard } from "@/components/guards/auth-guard"
import { GuestGuard } from "@/components/guards/guest-guard"
import { SetupGate } from "@/components/guards/setup-gate"
import { DashboardLayout } from "@/components/layouts/dashboard-layout"
import { LogsLayout } from "@/components/layouts/logs-layout"
import { RouteErrorBoundary } from "@/components/ui/route-error-boundary"
import { ServerRoute } from "@/components/node/server-route"
import { RouterRedirect, VpnRedirect } from "@/components/router/router-redirect"

const Login = lazy(() => import("@/pages/login"))
const Dashboard = lazy(() => import("@/pages/dashboard"))
const Setup = lazy(() => import("@/pages/setup"))
const SetupKeep = lazy(() => import("@/pages/setup/keep"))
const WAN = lazy(() => import("@/pages/wan"))
const LAN = lazy(() => import("@/pages/lan"))
const DNS = lazy(() => import("@/pages/dns"))
const WIFI = lazy(() => import("@/pages/wifi"))
const VPNServer = lazy(() => import("@/pages/vpn-server"))
const RouterFlow = lazy(() => import("@/pages/router/flow"))
const Users = lazy(() => import("@/pages/users"))
const UserDetail = lazy(() => import("@/pages/users/[id]"))
const Subscriptions = lazy(() => import("@/pages/subscriptions"))
const Nodes = lazy(() => import("@/pages/nodes"))
const NodeDetail = lazy(() => import("@/pages/nodes/[id]"))
const Settings = lazy(() => import("@/pages/settings"))
const Certificates = lazy(() => import("@/pages/certificates"))
const Hosts = lazy(() => import("@/pages/hosts"))
const AccessLogs = lazy(() => import("@/pages/access-logs"))
const AccessHistory = lazy(() => import("@/pages/access-history"))
const Audit = lazy(() => import("@/pages/audit"))
const Backup = lazy(() => import("@/pages/backup"))
const Alerts = lazy(() => import("@/pages/alerts"))
const SubPanel = lazy(() => import("@/pages/sub/[uuid]"))
// const Chats = lazy(() => import("@/pages/chats"))
const NotFound = lazy(() => import("@/pages/not-found"))

function r(element: React.ReactNode) {
  return <RouteErrorBoundary>{element}</RouteErrorBoundary>
}

function RedirectWithSearch({ to }: { to: string }) {
  const { search } = useLocation()
  return <Navigate to={{ pathname: to, search }} replace />
}

export const router = createBrowserRouter([
  // Public: subscription page
  { path: "/sub/:uuid", element: r(<SubPanel />) },

  // Public: keeps a setup that moved the panel to a new address
  { path: "/setup/keep", element: r(<SetupKeep />) },

  // Guest-only
  {
    element: <GuestGuard />,
    children: [
      { path: "/login", element: r(<Login />) },
    ],
  },

  // Protected
  {
    element: <AuthGuard />,
    children: [
      // Full screen, without the tabs
      { path: "/setup", element: r(<Setup />) },
      { element: <SetupGate />, children: [{ element: <DashboardLayout />, children: [
        { path: "/dashboard", element: r(<Dashboard />) },
        { path: "/users", element: r(<Users />) },
        { path: "/users/:id", element: r(<UserDetail />) },
        { path: "/server", element: r(<ServerRoute />) },
        { path: "/nodes", element: r(<Nodes />) },
        { path: "/nodes/:id", element: r(<NodeDetail />) },
        { path: "/wan", element: r(<WAN />) },
        { path: "/lan", element: r(<LAN />) },
        { path: "/dns", element: r(<DNS />) },
        { path: "/wifi", element: r(<WIFI />) },
        { path: "/vpn", element: <VpnRedirect /> },
        { path: "/vpn-server", element: r(<VPNServer />) },
        { path: "/router/flow", element: r(<RouterFlow />) },
        // Old addresses; bookmarks and shared trace links must keep working.
        { path: "/router", element: <RouterRedirect /> },
        { path: "/network", element: <RouterRedirect /> },
        { path: "/network/flow", element: <RedirectWithSearch to="/router/flow" /> },
        { path: "/subscriptions", element: r(<Subscriptions />) },
        { path: "/accounts", element: <Navigate to="/subscriptions" replace /> },
        // { path: "/chats", element: r(<Chats />) },
        // one route, so moving between the section list and a section keeps unsaved edits
        { path: "/settings/:section?", element: r(<Settings />) },
        { path: "/certificates", element: r(<Certificates />) },
        { path: "/domains", element: <Navigate to="/certificates" replace /> },
        { path: "/hosts", element: r(<Hosts />) },
        { path: "/tunnels", element: <Navigate to="/nodes" replace /> },
        {
          element: <LogsLayout />,
          children: [
            { path: "/access-logs", element: r(<AccessLogs />) },
            { path: "/access-history", element: r(<AccessHistory />) },
            { path: "/audit", element: r(<Audit />) },
          ],
        },
        { path: "/logs", element: <Navigate to="/access-logs" replace /> },
        { path: "/access-history-search", element: <RedirectWithSearch to="/access-history" /> },
        { path: "/backup", element: r(<Backup />) },
        { path: "/alerts", element: r(<Alerts />) },
      ] }] },
    ],
  },

  { path: "/", element: <Navigate to="/dashboard" replace /> },
  { path: "*", element: r(<NotFound />) },
], {
  basename: getApiBaseUrl() || "/",
})
