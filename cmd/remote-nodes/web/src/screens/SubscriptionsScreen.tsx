import { useMemo, useState } from 'react'
import { TableSkeleton, TilesSkeleton } from '../components/skeletons'
import { DataTable } from '@nasnet-community/ui'
import { ErrorBox } from '../components/ui'
import { usePlaces } from '../hooks/usePlaces'
import { usePoll } from '../hooks/usePoll'
import { useErrorText, useLang } from '../i18n'
import { subscriptions as subscriptionsApi, type AppConfig } from '../lib/api'
import {
  onNodes,
  onlineAt,
  readyNodes,
  sortByName,
  subscriptionStatus,
  totals,
  trafficText,
  upDown,
} from '../lib/subscriptions'
import { shareTarget, useSubscriptionDialogs } from './SubscriptionDialogs'
import {
  AddButton,
  matchName,
  NoMatch,
  SubscriptionsCard,
  DaysCell,
  EmptyState,
  LimitsCell,
  NameWithStatus,
  QuotaSummary,
  RowButtons,
  Tile,
  Tiles,
  type RowActions,
} from './SubscriptionParts'

/** The Subscriptions tab: every subscription, where it is connected and what it has moved. Where it is switched on is set in its Edit dialog. */
export function SubscriptionsScreen({ config, onChanged }: { config: AppConfig | null; onChanged: () => void }) {
  const { t, fmt, lang } = useLang()
  const errorText = useErrorText()
  const subs = usePoll(subscriptionsApi.list, 10000)
  const { places: nodes, error: placesError } = usePlaces()

  const ready = useMemo(() => readyNodes(nodes ?? []), [nodes])
  // with the router's own entry among them they are places, and not nodes alone
  const router = ready.some((n) => n.id === 'router')
  const list = useMemo(() => sortByName(subs.data ?? [], lang), [subs.data, lang])
  const [query, setQuery] = useState('')
  const loaded = subs.data !== null && nodes !== null
  const max = config?.maxSubscriptions ?? 0
  const count = subs.data?.length ?? config?.subscriptionCount ?? 0
  const error = subs.error ?? placesError

  const dialogs = useSubscriptionDialogs({
    nodes,
    count,
    max,
    onChanged: () => {
      void subs.reload()
      onChanged()
    },
  })

  const rows = list.map((s) => {
    const target = shareTarget(s, nodes ?? [])
    const actions: RowActions = { share: () => dialogs.share(target), edit: () => dialogs.edit(s) }
    return {
      s,
      status: subscriptionStatus(s, nodes ?? [], t, fmt, lang),
      traffic: trafficText(t, fmt, s.todayUp + s.todayDown, s.monthUp + s.monthDown),
      shareable: target.places.length > 0,
      actions,
    }
  })
  const shown = matchName(rows, query)

  // the numbers above the list
  const online = list.filter((s) => s.online === true)
  // with no place (or no subscription) there is nothing to be unsure about
  const known = list.length === 0 || ready.length === 0 || list.some((s) => s.online !== null)
  const where = ready.filter((n) => online.some((s) => onlineAt(s, n.id))).map((n) => n.name)
  const sum = totals(list)

  return (
    <div className="flex flex-col gap-4">
      {!loaded && error == null && <TilesSkeleton />}
      {loaded && (
        <Tiles>
          <Tile
            kind="count"
            label={t('subs.tile.subscriptions')}
            value={fmt.num(count)}
            unit={max > 0 ? t('subs.tile.of', { total: max }) : undefined}
            sub={max > 0 ? t('subs.tile.left', { n: Math.max(0, max - count) }) : ''}
          />
          <Tile
            kind="online"
            label={t('subs.tile.online')}
            value={known ? fmt.num(online.length) : '–'}
            sub={!known ? t('subs.tile.unknown') : online.length ? onNodes(t, lang, where, router) : t('subs.tile.nobody')}
          />
          <Tile kind="today" label={t('subs.tile.today')} value={fmt.bytes(sum.todayUp + sum.todayDown)} sub={upDown(t, fmt, sum.todayUp, sum.todayDown)} />
          <Tile kind="month" label={t('subs.tile.month')} value={fmt.bytes(sum.monthUp + sum.monthDown)} sub={upDown(t, fmt, sum.monthUp, sum.monthDown)} />
        </Tiles>
      )}

      <SubscriptionsCard query={query} onQuery={setQuery} searchable={list.length > 0} add={<AddButton count={count} max={max} onAdd={dialogs.add} />}>

      {error != null && <ErrorBox>{errorText(error)}</ErrorBox>}
      {!loaded && error == null && <TableSkeleton cols={5} />}

      {loaded && list.length === 0 && <EmptyState bare noNodes={ready.length === 0} onAdd={dialogs.add} />}

      {loaded && list.length > 0 && shown.length === 0 && <NoMatch query={query} />}

      {shown.length > 0 && (
        <>
          {/* a table from 1024 px, nasnet-ui's DataTable as in nasnet-panel: below that the tabs beside it leave no room for its actions */}
          <div className="hidden lg:block">
            <DataTable
              rows={shown}
              rowKey={(r) => String(r.s.id)}
              columns={[
                {
                  key: 'name',
                  header: t('subs.col.subscription'),
                  sortValue: (r) => r.s.name,
                  cell: ({ s, status }) => <NameWithStatus name={s.name} status={status} className="max-w-[220px]" />,
                },
                {
                  key: 'traffic',
                  header: t('subs.col.traffic'),
                  sortValue: (r) => r.s.todayUp + r.s.todayDown,
                  className: 'tabular whitespace-nowrap',
                  cell: ({ traffic }) => (
                    <>
                      <div>
                        {traffic.today} <span className="text-xs text-muted-foreground">{t('time.today')}</span>
                      </div>
                      <div className="text-xs text-muted-foreground">{traffic.month}</div>
                    </>
                  ),
                },
                {
                  key: 'limit',
                  header: t('subs.col.limits'),
                  // no limit sorts last
                  sortValue: (r) => (r.s.trafficLimit > 0 ? r.s.trafficLimit : null),
                  cell: ({ s }) => <LimitsCell s={s} />,
                },
                {
                  key: 'days',
                  header: t('subs.col.days'),
                  sortValue: (r) => (r.s.expiresAt ? Date.parse(r.s.expiresAt) : null),
                  cell: ({ s }) => <DaysCell s={s} />,
                },
                {
                  key: 'actions',
                  header: <span className="sr-only">{t('subs.col.actions')}</span>,
                  align: 'end',
                  cell: ({ s, shareable, actions }) => <RowButtons name={s.name} shareable={shareable} actions={actions} />,
                },
              ]}
            />
          </div>

          {/* cards below that */}
          <ul aria-label={t('tabs.subscriptions')} className="flex flex-col gap-3 lg:hidden">
            {shown.map(({ s, status, traffic, shareable, actions }) => (
              <li key={s.id} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
                <NameWithStatus name={s.name} status={status} />
                <QuotaSummary s={s} />
                <div className="flex items-end gap-2">
                  <div className="tabular min-w-0 flex-1 text-xs text-muted-foreground">{traffic.line}</div>
                  <RowButtons name={s.name} shareable={shareable} actions={actions} className="-my-1" />
                </div>
              </li>
            ))}
          </ul>

        </>
      )}
      </SubscriptionsCard>

      {dialogs.dialogs}
    </div>
  )
}
