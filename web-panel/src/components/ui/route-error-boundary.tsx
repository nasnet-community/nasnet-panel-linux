import { Suspense, type ReactNode } from "react"
import { useMatches } from "react-router"
import { ErrorBoundary } from "@/components/ui/error-boundary"
import { PageSkeleton } from "@/components/ui/page-skeleton"

interface RouteErrorBoundaryProps {
  children: ReactNode
}

export function RouteErrorBoundary({ children }: RouteErrorBoundaryProps) {
  // Keyed by route so each page gets a fresh boundary. Without the key React reuses
  // the previous page's boundary, and since navigation runs as a transition it
  // keeps the old page on screen until the new one has loaded. With it, the new
  // page opens at once and shows the skeleton while its code loads. The route,
  // not the path: moving between a page's own tabs (/settings/alerts) keeps the page.
  const routeId = useMatches().at(-1)?.id
  return (
    <ErrorBoundary key={routeId}>
      <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
    </ErrorBoundary>
  )
}
