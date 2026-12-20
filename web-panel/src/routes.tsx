import { createBrowserRouter, Navigate, useLocation } from "react-router"
import { lazy } from "react"
import { getApiBaseUrl } from "@/lib/config"
import { AuthGuard } from "@/components/guards/auth-guard"
import { GuestGuard } from "@/components/guards/guest-guard"
import { DashboardLayout } from "@/components/layouts/dashboard-layout"
import { LogsLayout } from "@/components/layouts/logs-layout"
import { RouteErrorBoundary } from "@/components/ui/route-error-boundary"
import { LocalNodeRedirect } from "@/components/node/local-node-redirect"

const Login = lazy(() => import("@/pages/login"))
const Dashboard = lazy(() => import("@/pages/dashboard"))
const Router = lazy(() => import("@/pages/router"))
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
    children: [{
      element: <DashboardLayout />,
      children: [
        { path: "/dashboard", element: r(<Dashboard />) },
        { path: "/users", element: r(<Users />) },
        { path: "/users/:id", element: r(<UserDetail />) },
        // The built-in node's address; keeps ?tab= and bookmarks.
        { path: "/server", element: r(<LocalNodeRedirect />) },
        { path: "/nodes", element: r(<Nodes />) },
        { path: "/nodes/:id", element: r(<NodeDetail />) },
        { path: "/router", element: r(<Router />) },
        { path: "/router/flow", element: r(<RouterFlow />) },
        // The old address; shared trace URLs must keep working.
        { path: "/network", element: <RedirectWithSearch to="/router" /> },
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
      ],
    }],
  },

  { path: "/", element: <Navigate to="/dashboard" replace /> },
  { path: "*", element: r(<NotFound />) },
], {
  basename: getApiBaseUrl() || "/",
})
