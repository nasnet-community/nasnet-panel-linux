import { useMemo, useState } from 'react'
import { TableSkeleton, TilesSkeleton } from '../components/skeletons'
import { DataTable } from '@nasnet-community/ui'
import { ErrorBox, cx } from '../components/ui'
import { useConfig, useConfigState } from '../hooks/useConfig'
import { usePlaces } from '../hooks/usePlaces'
import { usePoll } from '../hooks/usePoll'
import { useErrorText, useLang } from '../i18n'
import { api, local, type Node, type NodeUsage, type PlaceId } from '../lib/api'
import { unreachable } from '../lib/health'
import { nodeSubscriptionStatus, sortByName, trafficText, upDown } from '../lib/subscriptions'
import { useSubscriptionDialogs } from './SubscriptionDialogs'
import {
  AddButton,
  DaysCell,
  EmptyState,
  LimitsCell,
  matchName,
  NameWithStatus,
  NoMatch,
  QuotaSummary,
  RowButtons,
  SubscriptionsCard,
  Tile,
  Tiles,
  type RowActions,
} from './SubscriptionParts'

/** The place a list of subscriptions is for: a node, or the router's own entry. */
export interface ListPlace {
  id: PlaceId
  name: string
  /** it isn't answering: a switch is kept and takes effect when it is back */
  down: boolean
  usage: NodeUsage
}

/** A node's Subscriptions tab: every subscription of the router, and whether it is switched on for this node. */
export const NodeSubscriptionsTab = ({ node }: { node: Node }) => (
  <PlaceSubscriptions place={{ id: node.id, name: node.name, down: unreachable(node), usage: node.usage }} />
)

/** Every subscription of the router, and whether it is switched on for one place. */
export function PlaceSubscriptions({ place: node }: { place: ListPlace }) {
  const { t, fmt, lang } = useLang()
  const errorText = useErrorText()
  const config = useConfig()
  const { reload: reloadConfig } = useConfigState()
  const router = node.id === 'router'
  const list = usePoll(() => (node.id === 'router' ? local.subscriptions() : api.nodeSubscriptions(node.id)), 10000, [node.id])
  const { places: nodes } = usePlaces()
  const [query, setQuery] = useState('')

  const rows = useMemo(() => sortByName(list.data ?? [], lang), [list.data, lang])
  const down = node.down
  const max = config?.maxSubscriptions ?? 0
  const count = list.data?.length ?? config?.subscriptionCount ?? 0

  const dialogs = useSubscriptionDialogs({
    nodes,
    count,
    max,
    onChanged: () => {
      void list.reload()
      reloadConfig()
    },
  })

  const view = rows.map((s) => {
    const actions: RowActions = {
      share: () => dialogs.share({ id: s.id, name: s.name, places: [{ id: node.id, name: node.name, unreachable: down }] }),
      edit: () => dialogs.edit({ ...s, here: { place: { id: node.id, name: node.name, unreachable: down, installing: false }, on: s.enabled } }),
    }
    return {
      s,
      status: nodeSubscriptionStatus(s, t, fmt, Date.now(), router),
      traffic: trafficText(t, fmt, s.todayUp + s.todayDown, s.monthUp + s.monthDown),
      actions,
    }
  })

  const shown = matchName(view, query)

  // the numbers above the list
  const off = rows.filter((s) => !s.enabled)
  const online = rows.filter((s) => s.enabled && s.online === true)
  const u = node.usage

  return (
    <div className="flex flex-col gap-4">
      {!list.data && list.error == null && <TilesSkeleton />}
      {list.data && (
        <Tiles>
          <Tile
            kind="count"
            label={t(router ? 'subs.tile.thisRouter' : 'subs.tile.thisNode')}
            value={fmt.num(rows.length - off.length)}
            unit={t('subs.tile.of', { total: rows.length })}
            sub={
              !rows.length ? ''
              : !off.length ? t('subs.tile.allOn')
              : off.length === 1 ? t('subs.tile.offOne', { name: off[0].name })
              : t('subs.tile.offMany', { n: off.length })
            }
          />
          <Tile
            kind="online"
            label={t('subs.tile.online')}
            value={u.live ? fmt.num(online.length) : '–'}
            sub={
              !u.live ? (down ? t(router ? 'subs.tile.unknownRouter' : 'subs.tile.unknown') : t('subs.tile.notYet'))
              : online.length ? t('subs.tile.connections', { n: online.reduce((sum, s) => sum + (s.connections ?? 0), 0) })
              : t('subs.tile.nobody')
            }
          />
          <Tile kind="today" label={t('subs.tile.today')} value={fmt.bytes(u.todayUp + u.todayDown)} sub={upDown(t, fmt, u.todayUp, u.todayDown)} />
          <Tile kind="month" label={t('subs.tile.month')} value={fmt.bytes(u.monthUp + u.monthDown)} sub={upDown(t, fmt, u.monthUp, u.monthDown)} />
        </Tiles>
      )}

      <SubscriptionsCard query={query} onQuery={setQuery} searchable={rows.length > 0} add={<AddButton count={count} max={max} onAdd={dialogs.add} />}>
        {list.error != null && <ErrorBox>{errorText(list.error)}</ErrorBox>}
        {!list.data && list.error == null && <TableSkeleton cols={5} />}

        {list.data && rows.length === 0 && <EmptyState bare noNodes={false} onAdd={dialogs.add} />}
        {rows.length > 0 && shown.length === 0 && <NoMatch query={query} />}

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
                    cell: ({ s, status }) => <NameWithStatus name={s.name} status={status} off={!s.enabled} className="max-w-[260px]" />,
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
                    // a link exists only while it is switched on here
                    cell: ({ s, actions }) => <RowButtons name={s.name} shareable={s.enabled} actions={actions} />,
                  },
                ]}
              />
            </div>

            {/* cards below that */}
            <ul aria-label={t('tabs.subscriptions')} className="flex flex-col gap-3 lg:hidden">
              {shown.map(({ s, status, traffic, actions }) => (
                <li key={s.id} className={cx('flex flex-col gap-2.5 rounded-lg border border-border bg-card p-4', !s.enabled && 'text-muted-foreground')}>
                  <NameWithStatus name={s.name} status={status} off={!s.enabled} />
                  <QuotaSummary s={s} />
                  <div className="flex items-end gap-2">
                    <div className="tabular min-w-0 flex-1 text-xs text-muted-foreground">{traffic.line}</div>
                    <RowButtons name={s.name} shareable={s.enabled} actions={actions} className="-my-1" />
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
