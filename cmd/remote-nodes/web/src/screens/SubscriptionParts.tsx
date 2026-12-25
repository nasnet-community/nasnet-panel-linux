import { useEffect, useState, type ReactNode } from 'react'
import { Activity, ArrowDownUp, CalendarDays, Pencil, Plus, QrCode as QrIcon, SearchX, Users } from '../components/icons'
import { Button, CappedAddButton, Card, StatusDot, cx } from '../components/ui'
import { SearchInput, StatCard } from '@nasnet-community/ui'
import { useNow } from '../hooks/usePoll'
import { useLang } from '../i18n'
import { daysLeftOf, limitsOf, quotaTone, type Editable, type Place, type Status, type StatusKey } from '../lib/subscriptions'

const TILE = {
  count: { icon: Users, tone: 'warning' },
  online: { icon: Activity, tone: 'success' },
  today: { icon: ArrowDownUp, tone: 'info' },
  month: { icon: CalendarDays, tone: 'neutral' },
} as const

/** One number of the row above a list, with what it is and a small line under it: nasnet-ui's StatCard, as nasnet-panel's stat strips are. */
export function Tile({ kind, label, value, unit, sub }: { kind: keyof typeof TILE; label: string; value: ReactNode; unit?: string; sub: string }) {
  return <StatCard className="min-w-0" icon={TILE[kind].icon} tone={TILE[kind].tone} label={label} value={<span className="tabular">{value}</span>} aside={unit} hint={sub ? <span className="whitespace-normal">{sub}</span> : undefined} />
}

/** The four tiles, two by two until all four fit in a row. */
export const Tiles = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</div>

/** When `data` last changed, which for a polled list is when the last load arrived. */
export function useLoadedAt(data: unknown): number | null {
  const [at, setAt] = useState<number | null>(null)
  useEffect(() => {
    if (data) setAt(Date.now())
  }, [data])
  return at
}

/** "Updated 10 s ago", ticking. */
export function Updated({ at }: { at: number | null }) {
  const { t, fmt } = useLang()
  const now = useNow(1000)
  return <span className="text-xs text-muted-foreground">{at ? t('subs.updated', { ago: fmt.secondsAgo(new Date(at).toISOString(), now) }) : null}</span>
}

// the dot before a status: green while connected, hollow while switched on with nobody connected,
// amber when the hub stopped it, faint when it is off or nothing is known
const DOT_TONE: Record<StatusKey, 'online' | 'warn' | 'idle'> = { online: 'online', active: 'idle', off: 'idle', unknown: 'idle', limit: 'warn', expired: 'warn' }

/** A subscription's name with a dot in front for how it is doing; the words (Online, where, connections) open from the dot. */
export function NameWithStatus({ name, status, off = false, className }: { name: string; status: Status; /** switched off here: the name reads dimmed */ off?: boolean; className?: string }) {
  const more = [status.where, status.sub].filter(Boolean).join(' · ')
  return (
    <div data-status={status.key} className="flex min-w-0 items-center gap-1">
      <StatusDot tone={DOT_TONE[status.key]} label={status.label} reason={more || undefined} align="start" className="-ms-2 shrink-0" />
      <span className={cx('min-w-0 font-medium', off && 'text-muted-foreground')}>
        <Name className={className}>{name}</Name>
      </span>
    </div>
  )
}

/**
 * A subscription's name. It reads in its own direction (a Persian name in an English page and the other
 * way round), sits at the start of its cell either way, and is cut short when it is too long.
 */
export const Name = ({ children, className }: { children: string; className?: string }) => (
  <span dir="auto" className={cx('inline-block max-w-full truncate align-bottom', className)}>
    {children}
  </span>
)

/**
 * A place's name over a column of switches, with a dot for how it is doing. `brief`: beside a switch on a
 * phone's card. There a green dot means "connected here", so a place that is fine has none, and one that
 * isn't has a red one that stands for the word, which only screen readers get.
 */
export function NodeHead({ node, brief = false }: { node: Place; brief?: boolean }) {
  const { t } = useLang()
  const word = t(node.id === 'router' ? 'subs.notWorking' : 'subs.unreachable')
  return (
    <span className="inline-flex max-w-full items-center gap-1.5">
      <span dir="auto" className={brief ? 'truncate' : undefined}>
        {node.name}
      </span>
      {(!brief || node.unreachable) && <span aria-hidden="true" className={cx('h-1.5 w-1.5 shrink-0 rounded-full', node.unreachable ? 'bg-destructive' : 'bg-success')} />}
      {node.unreachable && <span className={brief ? 'sr-only' : 'text-xs font-medium text-destructive-text'}>{word}</span>}
    </span>
  )
}

/** The pencil of a row: the edit dialog, one click away and not only in the menu. */
export const EditButton = ({ name, onClick, className }: { name: string; onClick: () => void; className?: string }) => {
  const { t } = useLang()
  const label = t('subs.edit.title', { name })
  return (
    <Button size="sm" variant="ghost" className={className} aria-label={label} title={label} onClick={onClick}>
      <Pencil className="h-4 w-4" />
    </Button>
  )
}

export const ShareButton = ({ onClick, className }: { onClick: () => void; className?: string }) => {
  const { t } = useLang()
  return (
    <Button size="sm" variant="ghost" className={className} onClick={onClick}>
      <QrIcon className="h-4 w-4" /> {t('subs.share')}
    </Button>
  )
}

/** What a row can do. Resetting its usage and deleting it are in the Edit dialog. */
export interface RowActions {
  share: () => void
  /** name, traffic limit and end date, in one dialog */
  edit: () => void
}

/** A row's two actions: Share while it has a link somewhere, and Edit. */
export function RowButtons({ name, shareable, actions, className }: { name: string; shareable: boolean; actions: RowActions; className?: string }) {
  return (
    <div className={cx('flex items-center justify-end gap-1', className)}>
      {shareable && <ShareButton onClick={actions.share} />}
      <EditButton name={name} onClick={actions.edit} />
    </div>
  )
}

/** Keeps the subscriptions whose name holds the query, case ignored. */
export function matchName<T extends { s: { name: string } }>(rows: T[], query: string): T[] {
  const q = query.trim().toLocaleLowerCase()
  return q ? rows.filter((r) => r.s.name.toLocaleLowerCase().includes(q)) : rows
}

/** The card a subscriptions list sits in, as nasnet-panel's tables do: title, search and Add on top. */
export function SubscriptionsCard({ query, onQuery, searchable, add, children }: { query: string; onQuery: (q: string) => void; /** there is something to search */ searchable: boolean; add: ReactNode; children: ReactNode }) {
  const { t } = useLang()
  return (
    <section aria-labelledby="subs-title" className="flex flex-col gap-4 rounded-lg border border-border bg-card p-6 text-card-foreground shadow-sm max-sm:p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="subs-title" className="me-auto flex items-center gap-2 text-base font-semibold">
          <Users className="h-4 w-4" />
          {t('tabs.subscriptions')}
        </h2>
        {searchable && (
          <SearchInput size="sm" value={query} onValueChange={onQuery} placeholder={t('subs.search')} aria-label={t('subs.search')} clearLabel={t('subs.searchClear')} className="w-full sm:w-56" />
        )}
        {add}
      </div>
      {children}
    </section>
  )
}

/** Said in place of the list when the search keeps nothing. */
export function NoMatch({ query }: { query: string }) {
  const { t } = useLang()
  return (
    <div className="flex flex-col items-center gap-2 p-6 text-center text-sm text-muted-foreground">
      <SearchX className="h-7 w-7 opacity-70" />
      <p dir="auto">{t('subs.noMatch', { q: query.trim() })}</p>
    </div>
  )
}

/** Add subscription; at the limit a popover on it says why. */
export function AddButton({ count, max, onAdd }: { count: number; max: number; onAdd: () => void }) {
  const { t } = useLang()
  return <CappedAddButton label={t('subs.add')} full={max > 0 && count >= max} title={t('subs.limit.title', { max })} why={t('subs.limit.why')} onAdd={onAdd} />
}

/** What a list shows before the first subscription. `noNodes`: there is nothing for one to be switched on for yet, no node and not the router. */
export function EmptyState({ noNodes, onAdd, bare = false }: { noNodes: boolean; onAdd: () => void; /** already in a card: no card of its own */ bare?: boolean }) {
  const { t } = useLang()
  const Box = bare ? 'div' : Card
  return (
    <Box className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <Users className="h-6 w-6 text-muted-foreground" />
      <h2 className="text-base font-semibold">{t('subs.empty.title')}</h2>
      <p className="max-w-md text-sm text-muted-foreground">{t('subs.empty.text')}</p>
      {noNodes && <p className="max-w-md text-sm text-muted-foreground">{t('subs.empty.noNodes')}</p>}
      <Button variant="success" className="mt-1" onClick={onAdd}>
        <Plus className="h-4 w-4" /> {t('subs.addFirst')}
      </Button>
    </Box>
  )
}

const BAR: Record<ReturnType<typeof quotaTone>, string> = { ok: 'bg-success', warn: 'bg-warning', bad: 'bg-destructive' }

/** A thin bar for how much of a limit is used. */
function Meter({ pct, label }: { pct: number; label: string }) {
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-soft">
      <div className={cx('h-full rounded-full', BAR[quotaTone(pct)])} style={{ width: `${pct}%` }} />
    </div>
  )
}

type Quota = Pick<Editable, 'trafficLimit' | 'trafficUsed' | 'expiresAt' | 'stopped'>

const WHEN: Record<'muted' | 'warn' | 'bad', string> = { muted: 'text-muted-foreground', warn: 'text-warning-text', bad: 'text-destructive-text' }

/** The Traffic limit column: how much of the limit is used, with its bar. */
export function LimitsCell({ s }: { s: Quota }) {
  const { t, fmt } = useLang()
  const l = limitsOf(s, t, fmt)
  if (l.pct === null) return <span className="text-xs text-muted-foreground">{l.head}</span>
  return (
    <div className="flex min-w-[8rem] max-w-[15rem] flex-col gap-1.5">
      <span className="tabular whitespace-nowrap text-sm">{l.head}</span>
      <Meter pct={l.pct} label={t('subs.quota.traffic')} />
    </div>
  )
}

/** The Days left column: the days to the end date, coloured as it nears, with the date under them. */
export function DaysCell({ s }: { s: Quota }) {
  const { t, fmt } = useLang()
  const now = useNow(60000)
  const d = daysLeftOf(s.expiresAt, t, fmt, now)
  if (!d.date) return <span className="text-xs text-muted-foreground">{d.head}</span>
  return (
    <div className="flex flex-col gap-0.5 whitespace-nowrap">
      <span className={cx('tabular text-sm', d.tone !== 'muted' && WHEN[d.tone])}>{d.head}</span>
      <span className="tabular text-xs text-muted-foreground">{d.date}</span>
    </div>
  )
}

/**
 * Both on a phone's card, in a small box. A card has no column to keep in line, so the box is left
 * out when there is no limit and no end date.
 */
export function QuotaSummary({ s }: { s: Quota }) {
  const { t, fmt } = useLang()
  const now = useNow(60000)
  const l = limitsOf(s, t, fmt)
  const d = daysLeftOf(s.expiresAt, t, fmt, now)
  if (l.pct === null && !d.date) return null
  return (
    <div className="flex flex-col gap-1 rounded-md border border-border px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="tabular text-sm">{l.head}</span>
        {d.long && <span className={cx('tabular text-xs', WHEN[d.tone])}>{d.long}</span>}
      </div>
      {l.pct !== null && <Meter pct={l.pct} label={t('subs.quota.traffic')} />}
    </div>
  )
}
