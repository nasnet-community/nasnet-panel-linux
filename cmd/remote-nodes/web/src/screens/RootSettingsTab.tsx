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
  return (
    <Dialog wide title={t('rs.routes')} description={t('rs.routes.hint')} onClose={onClose}>
      <DataTable
        rows={routes}
        rowKey={(r) => r.address}
        caption={<span className="sr-only">{t('rs.routes.caption')}</span>}
        columns={[
          { key: 'address', header: t('rs.col.address'), sortValue: (r) => r.address, className: 'font-mono whitespace-nowrap', cell: (r) => <span dir="ltr">{r.address}</span> },
          { key: 'usedFor', header: t('rs.col.usedFor'), sortValue: (r) => t(`route.${r.usedFor}` as MsgKey), cell: (r) => t(`route.${r.usedFor}` as MsgKey) },
          { key: 'via', header: t('rs.col.route'), sortValue: (r) => t(`route.${r.via}` as MsgKey), cell: (r) => t(`route.${r.via}` as MsgKey) },
          {
            key: 'status',
            header: t('rs.col.status'),
            sortValue: (r) => (r.ready ? 1 : 0),
            className: 'whitespace-nowrap',
            cell: (r) => <Badge tone={r.ready ? 'online' : 'warn'}>{r.ready ? t('route.ready') : t('route.missing')}</Badge>,
          },
        ]}
      />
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
