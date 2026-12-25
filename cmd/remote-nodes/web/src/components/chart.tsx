import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { useLang } from '../i18n'
import type { Traffic } from '../lib/api'
import { axisRate, plot } from '../lib/node'

const W = 600
const H = 240

/**
 * The last 15 minutes of a node's traffic: download in green over a light fill, upload
 * in amber, in the shades the theme has for text, since the plain ones are too pale on a white card.
 * Everything is placed from the left, so it stays a timeline, oldest first, in Persian too,
 * while the words read in the page's direction. Screen readers get one sentence in place of the drawing.
 */
export function TrafficChart({ traffic, now }: { traffic: Traffic; now: number }) {
  const { t, fmt } = useLang()
  const p = useMemo(() => plot(traffic, now, W, H), [traffic, now])
  // the sample under the pointer, or picked with the arrow keys
  const [hover, setHover] = useState<number | null>(null)
  const pt = hover !== null ? p.points[Math.min(hover, p.points.length - 1)] : undefined
  const nearest = (share: number) => p.points.reduce((best, q, i) => (Math.abs(q.x - share) < Math.abs(p.points[best].x - share) ? i : best), 0)
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!p.drawn) return
    const box = e.currentTarget.getBoundingClientRect()
    setHover(nearest((e.clientX - box.left) / box.width))
  }
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!p.drawn) return
    // the timeline runs left to right in both languages, so the arrows do too
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (e.key === 'Escape') setHover(null)
    if (!step) return
    e.preventDefault()
    setHover((h) => Math.max(0, Math.min(p.points.length - 1, (h ?? p.points.length) + step)))
  }
  const label = p.last ? t('chart.label', { down: fmt.rate(p.last.down), peak: fmt.rate(p.peak), up: fmt.rate(p.last.up) }) : t('chart.none')

  return (
    <div role="group" aria-label={label} className="relative mt-3 pl-16 rtl:pl-[7.5rem]">
      {/* the unit is written out, which Persian makes long, so its axis gets more room */}
      <div className="absolute inset-y-0 left-0 flex w-14 flex-col justify-between whitespace-nowrap pb-6 text-right text-[11px] leading-tight text-muted-foreground rtl:w-28">
        <span className="-mt-1.5">{axisRate(fmt, p.top)}</span>
        <span>{axisRate(fmt, p.top / 2)}</span>
        <span className="-mb-1.5">{fmt.num(0)}</span>
      </div>
      <div
        className="relative h-[240px] rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        tabIndex={p.drawn ? 0 : undefined}
        aria-label={p.drawn ? t('chart.explore') : undefined}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
          {[0, H / 2, H].map((g) => (
            <line key={g} x1={0} x2={W} y1={g} y2={g} stroke="var(--border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {p.drawn && (
            <>
              <path d={p.area} fill="var(--success)" opacity={0.15} />
              <path d={p.down} fill="none" stroke="var(--success-text)" strokeWidth={2} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
              <path d={p.up} fill="none" stroke="var(--warning-text)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
            </>
          )}
        </svg>
        {pt && (
          <>
            <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-border-strong" style={{ left: `${pt.x * 100}%` }} />
            <span aria-hidden="true" className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-success-text" style={{ left: `${pt.x * 100}%`, top: `${pt.yDown * 100}%` }} />
            <span aria-hidden="true" className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-warning-text" style={{ left: `${pt.x * 100}%`, top: `${pt.yUp * 100}%` }} />
            {/* on the side with more room, so it never runs off the chart */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-2 z-10 flex min-w-36 flex-col gap-1 rounded-md border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md"
              style={pt.x > 0.5 ? { right: `calc(${(1 - pt.x) * 100}% + 10px)` } : { left: `calc(${pt.x * 100}% + 10px)` }}
            >
              <span className="text-muted-foreground">{fmt.secondsAgo(pt.at, now)}</span>
              <span className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="size-2.5 shrink-0 rounded-sm bg-success-text" />
                  {t('traffic.down')}
                </span>
                <b className="tabular font-semibold">{fmt.rate(pt.down)}</b>
              </span>
              <span className="flex items-center justify-between gap-4">
                <span className="flex items-center gap-1.5">
                  <span aria-hidden="true" className="size-2.5 shrink-0 rounded-sm bg-warning-text" />
                  {t('traffic.up')}
                </span>
                <b className="tabular font-semibold">{fmt.rate(pt.up)}</b>
              </span>
            </div>
          </>
        )}
        {!p.drawn && <span className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-muted-foreground">{t('chart.empty')}</span>}
      </div>
      {/* what the tooltip shows, read out as the arrow keys move */}
      <span role="status" className="sr-only">
        {pt && `${fmt.secondsAgo(pt.at, now)}: ${t('traffic.down')} ${fmt.rate(pt.down)}, ${t('traffic.up')} ${fmt.rate(pt.up)}`}
      </span>
      <div className="relative mt-1.5 h-4 text-[11px] text-muted-foreground">
        <span className="absolute left-0">{t('chart.minAgo', { n: 15 })}</span>
        {/* a phone has no room for the middle two, least of all in Persian, and the ends say what the chart covers */}
        <span className="absolute left-1/3 hidden -translate-x-1/2 whitespace-nowrap sm:inline">{t('chart.min', { n: 10 })}</span>
        <span className="absolute left-2/3 hidden -translate-x-1/2 whitespace-nowrap sm:inline">{t('chart.min', { n: 5 })}</span>
        <span className="absolute right-0">{t('chart.now')}</span>
      </div>
    </div>
  )
}
