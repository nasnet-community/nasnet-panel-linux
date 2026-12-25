import { Skeleton } from '@nasnet-community/ui'
import { useLang } from '../i18n'

// Placeholders in the shape of what is loading, as nasnet-panel shows them. Each says "Loading" to screen readers once.

function Loading() {
  const { t } = useLang()
  return <span className="sr-only">{t('chart.loading')}</span>
}

const box = 'rounded-lg border border-border bg-card shadow-sm'

/** The nodes' cards: an icon, a name and an address, and a line of numbers. */
export function CardsSkeleton({ n = 3 }: { n?: number }) {
  return (
    <div role="status" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Loading />
      {Array.from({ length: n }, (_, i) => (
        <div key={i} aria-hidden="true" className={`${box} flex flex-col gap-5 p-4`}>
          <div className="flex items-center gap-3">
            <Skeleton className="size-10 rounded-md" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-36" />
            </div>
          </div>
          <Skeleton className="h-4 w-44" />
        </div>
      ))}
    </div>
  )
}

/** The four numbers above a list. */
export function TilesSkeleton() {
  return (
    <div aria-hidden="true" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className={`${box} flex flex-col gap-3 p-4`}>
          <div className="flex items-center gap-2">
            <Skeleton className="size-7 rounded-full" />
            <Skeleton className="h-3 w-20" />
          </div>
          <Skeleton className="h-6 w-16" />
          <Skeleton className="h-3 w-24" />
        </div>
      ))}
    </div>
  )
}

/** A table's header and rows, in a bordered box like nasnet-ui's DataTable. */
export function TableSkeleton({ rows = 5, cols = 4 }: { rows?: number; cols?: number }) {
  return (
    <div role="status" className="overflow-hidden rounded-md border border-border">
      <Loading />
      <div aria-hidden="true">
        <div className="flex gap-6 bg-muted/50 px-4 py-3.5">
          {Array.from({ length: cols }, (_, c) => (
            <Skeleton key={c} className="h-3 flex-1" />
          ))}
        </div>
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="flex items-center gap-6 border-t border-border px-4 py-4">
            {Array.from({ length: cols }, (_, c) => (
              <div key={c} className="flex flex-1 flex-col gap-1.5">
                <Skeleton className={c === 0 ? 'h-4 w-3/4' : 'h-3.5 w-2/3'} />
                {c < 2 && <Skeleton className="h-3 w-1/2" />}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

/** A card with a title, a line under it, and a body. */
export function BoxSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div role="status" className={`${box} flex flex-col gap-3 p-4`}>
      <Loading />
      <Skeleton aria-hidden="true" className="h-4 w-32" />
      <Skeleton aria-hidden="true" className="h-3 w-64" />
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} aria-hidden="true" className="h-9 w-full" />
      ))}
    </div>
  )
}

/** A traffic chart while its readings load. */
export const ChartSkeleton = () => (
  <div role="status" className="mt-3">
    <Loading />
    <Skeleton aria-hidden="true" className="h-[240px] w-full" />
  </div>
)

/** A node's (or the local node's) page: its header, the sidebar, and the first tab. */
export function PlaceSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-5">
      <Loading />
      <div aria-hidden="true" className={`${box} flex items-center justify-between gap-3 p-4`}>
        <div className="flex flex-col gap-2">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-3 w-72 max-w-full" />
        </div>
        <Skeleton className="hidden h-8 w-48 sm:block" />
      </div>
      <div aria-hidden="true" className="flex flex-col gap-4 md:flex-row md:gap-6">
        <div className={`${box} flex gap-2 p-1 md:w-55 md:shrink-0 md:flex-col md:self-start`}>
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-9 flex-1 md:flex-none" />
          ))}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className={`${box} flex flex-col gap-3 p-4`}>
            <Skeleton className="h-5 w-48" />
            <div className="flex flex-wrap gap-2">
              <Skeleton className="h-5 w-28" />
              <Skeleton className="h-5 w-28" />
              <Skeleton className="h-5 w-28" />
            </div>
          </div>
          <div className={`${box} p-4`}>
            <Skeleton className="h-[240px] w-full" />
          </div>
        </div>
      </div>
    </div>
  )
}

/** The badges at the top of the page and the Routes button, while the router's state loads. */
export const BadgesSkeleton = () => (
  <div aria-hidden="true" className="flex items-center justify-between gap-2">
    <div className="flex min-w-0 flex-wrap gap-2">
      <Skeleton className="h-6 w-32 rounded-md" />
      <Skeleton className="h-6 w-28 rounded-md" />
      <Skeleton className="h-6 w-36 rounded-md" />
    </div>
    <Skeleton className="h-8 w-24" />
  </div>
)
