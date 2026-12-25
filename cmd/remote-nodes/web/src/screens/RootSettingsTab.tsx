import { DataTable } from '@nasnet-community/ui'
import { BoxSkeleton } from '../components/skeletons'
import { useState } from 'react'
import { Route } from '../components/icons'
import { Badge, Button, Dialog } from '../components/ui'
import { useLang, type MsgKey } from '../i18n'
import type { AppConfig, Entry } from '../lib/api'
import { BackupCard } from './BackupCard'

type RouteRow = Entry['routes'][number]

/** The router's routes, one per address, in a dialog the Routes button opens. */
function RoutesDialog({ routes, onClose }: { routes: RouteRow[]; onClose: () => void }) {
  const { t } = useLang()
  const used = (r: RouteRow) => t(`route.${r.usedFor}` as MsgKey)
  const via = (r: RouteRow) => t(`route.${r.via}` as MsgKey)
  const status = (r: RouteRow) => <Badge tone={r.ready ? 'online' : 'warn'}>{r.ready ? t('route.ready') : t('route.missing')}</Badge>
  return (
    <Dialog wide title={t('rs.routes')} description={t('rs.routes.hint')} onClose={onClose}>
      <div className="max-sm:hidden">
        <DataTable
          rows={routes}
          rowKey={(r) => r.address}
          caption={<span className="sr-only">{t('rs.routes.caption')}</span>}
          columns={[
            { key: 'address', header: t('rs.col.address'), sortValue: (r) => r.address, className: 'font-mono whitespace-nowrap', cell: (r) => <span dir="ltr">{r.address}</span> },
            { key: 'usedFor', header: t('rs.col.usedFor'), sortValue: used, cell: used },
            { key: 'via', header: t('rs.col.route'), sortValue: via, cell: via },
            {
              key: 'status',
              header: t('rs.col.status'),
              sortValue: (r) => (r.ready ? 1 : 0),
              className: 'whitespace-nowrap',
              cell: status,
            },
          ]}
        />
      </div>
      {/* a phone has no room for four columns: each address becomes two lines */}
      <ul className="divide-y divide-border sm:hidden" aria-label={t('rs.routes.caption')}>
        {routes.map((r) => (
          <li key={r.address} className="py-2.5 text-sm">
            <div className="flex items-center justify-between gap-3">
              <span dir="ltr" className="font-mono">
                {r.address}
              </span>
              {status(r)}
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {used(r)} · {via(r)}
            </div>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}

/** The Routes button: it sits in the row of badges at the top of the page and opens the routes. */
export function RoutesButton({ routes }: { routes: RouteRow[] }) {
  const { t } = useLang()
  const [open, setOpen] = useState(false)
  const missing = routes.filter((r) => !r.ready).length
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <Route className="h-3.5 w-3.5" />
        {t('rs.routes.button')}
        {/* a missing route drops traffic, so the button says so before it is opened */}
        {missing > 0 && (
          <Badge tone="warn" className="ms-1">
            {t('rs.routes.missing', { n: missing })}
          </Badge>
        )}
      </Button>
      {open && <RoutesDialog routes={routes} onClose={() => setOpen(false)} />}
    </>
  )
}

/** The router's Settings tab: the backup. The routes open from the top of the page; the plugin's version is in the footer. */
export function RootSettingsTab({ config, onChanged }: { config: AppConfig | null; onChanged: () => void }) {
  if (!config) return <BoxSkeleton />
  return <BackupCard config={config} onChanged={onChanged} />
}
