import { Head } from '../components/section'
import { Badge, Card, Spinner } from '../components/ui'
import { useLang, type MsgKey } from '../i18n'
import type { AppConfig, Entry } from '../lib/api'
import { BackupCard } from './BackupCard'

function RoutesCard({ routes }: { routes: Entry['routes'] }) {
  const { t } = useLang()
  const used = (r: Entry['routes'][number]) => t(`route.${r.usedFor}` as MsgKey)
  const via = (r: Entry['routes'][number]) => t(`route.${r.via}` as MsgKey)
  const status = (r: Entry['routes'][number]) => <Badge tone={r.ready ? 'online' : 'warn'}>{r.ready ? t('route.ready') : t('route.missing')}</Badge>
  return (
    <Card className="flex flex-col gap-3 p-4">
      <Head title={t('rs.routes')} hint={t('rs.routes.hint')} />
      <table className="hidden w-full text-start text-sm sm:table">
        <caption className="sr-only">{t('rs.routes.caption')}</caption>
        <thead className="border-b border-border text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="py-2.5 pe-3 text-start font-medium">
              {t('rs.col.address')}
            </th>
            <th scope="col" className="px-3 py-2.5 text-start font-medium">
              {t('rs.col.usedFor')}
            </th>
            <th scope="col" className="px-3 py-2.5 text-start font-medium">
              {t('rs.col.route')}
            </th>
            <th scope="col" className="py-2.5 ps-3 text-start font-medium">
              {t('rs.col.status')}
            </th>
          </tr>
        </thead>
        <tbody>
          {routes.map((r) => (
            <tr key={r.address} className="border-b border-border last:border-0">
              <td dir="ltr" className="whitespace-nowrap py-3 pe-3 text-start font-mono">
                {r.address}
              </td>
              <td className="px-3 py-3">{used(r)}</td>
              <td className="px-3 py-3">{via(r)}</td>
              <td className="whitespace-nowrap py-3 ps-3">{status(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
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
    </Card>
  )
}

/** The router's Settings tab: its routes and the backup. The plugin's version, source and notices are in the page's footer. */
export function RootSettingsTab({ config, onChanged }: { config: AppConfig | null; onChanged: () => void }) {
  if (!config) return <Spinner />
  return (
    <div className="grid items-start gap-4 md:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-4">
        <RoutesCard routes={config.entry.routes ?? []} />
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        <BackupCard config={config} onChanged={onChanged} />
      </div>
    </div>
  )
}
