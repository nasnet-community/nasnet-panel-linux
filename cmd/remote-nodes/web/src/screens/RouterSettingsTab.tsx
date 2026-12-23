import { KeyRound, Pencil } from '../components/icons'
import { Head } from '../components/section'
import { Button, Card } from '../components/ui'
import { useLang } from '../i18n'
import type { Local } from '../lib/api'
import { LeavesThroughCard } from './LeavesThrough'
import { CopyField, ServerName } from './NodeSettingsTab'

interface Props {
  local: Local
  onChangeName: () => void
  onNewPort: () => void
  onChangeTarget: () => void
  onRotate: () => void
  /** stop accepting the old server names it kept */
  onForgetNames: () => void
  /** a server name to confirm; empty is the Reality target's own */
  onChangeSni: (sni: string) => void
  /** a new "Leaves through" to confirm: an outbound, or 0 for the router's VPN */
  onRoute: (outboundId: number, target: string) => void
}

/** What can be changed on the router's own entry. Each change is a button that opens its own dialog; none saves from the page. */
export function RouterSettingsTab({ local, onChangeName, onNewPort, onChangeTarget, onRotate, onForgetNames, onChangeSni, onRoute }: Props) {
  const { t } = useLang()
  const source = local.hostSource === 'own' ? t('router.source.own') : local.hostSource === 'cloud' ? t('router.source.cloud') : ''

  return (
    <div className="flex flex-col gap-4">
      {/* one list: each setting is a row of the same card */}
      <Card className="divide-y divide-border">
      <section className="flex flex-col gap-2 p-4">
        <Head title={t('router.set.address')} hint={t('router.set.address.hint')}>
          <Button size="sm" onClick={onChangeName}>
            <Pencil className="h-3.5 w-3.5" /> {t('router.set.address.change')}
          </Button>
        </Head>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {local.host ? (
            <b dir="ltr" className="break-all font-mono">
              {local.host}
            </b>
          ) : (
            <span className="text-warning-text">{t('router.set.address.none')}</span>
          )}
          {source && <span className="text-xs text-muted-foreground">{source}</span>}
        </div>
      </section>

      <section className="flex flex-col gap-2 p-4">
        <Head title={t('set.port')} hint={t('router.set.port.hint')}>
          <Button size="sm" onClick={onNewPort}>
            <Pencil className="h-3.5 w-3.5" /> {t('router.set.port.new')}
          </Button>
        </Head>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {t('set.port')}{' '}
          {local.port !== null ? (
            <b dir="ltr" className="font-mono">
              {local.port}
            </b>
          ) : (
            <span className="text-muted-foreground">{t('router.set.port.none')}</span>
          )}
        </div>
        {local.portRefused !== null && local.portRefused !== undefined && (
          <p role="status" className="text-xs text-warning-text">
            {t('router.set.port.refused', { port: String(local.portRefused) })}
          </p>
        )}
      </section>

      <LeavesThroughCard bare outboundId={local.outboundId ?? 0} where="router" onSave={onRoute} />

      <section className="flex flex-col gap-2 p-4">
        <Head title={t('set.target')} hint={t('router.set.target.hint')}>
          <Button size="sm" onClick={onChangeTarget}>
            <Pencil className="h-3.5 w-3.5" /> {t('set.target.change')}
          </Button>
        </Head>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {local.handshakeTarget ? <b dir="ltr">{local.handshakeTarget}</b> : <span className="text-muted-foreground">{t('router.set.target.none')}</span>}
        </div>
        {local.handshakeTarget && local.targetSource && <p className="text-xs text-muted-foreground">{t(`set.target.source.${local.targetSource}`)}</p>}
        {local.targetSource === 'legacy' && <p className="text-xs text-warning-text">{t('router.target.legacy')}</p>}
        {local.targetUnkept && <p className="text-xs text-warning-text">{t('router.target.unkept')}</p>}
        {(local.keptNames?.length ?? 0) > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{t('set.kept', { names: (local.keptNames ?? []).join(', ') })}</span>
            <Button size="sm" variant="danger" onClick={onForgetNames}>
              {t('set.kept.forget')}
            </Button>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3 p-4">
        <Head title={t('set.keys')} hint={t('router.set.keys.hint')}>
          <Button size="sm" onClick={onRotate}>
            <KeyRound className="h-3.5 w-3.5" /> {t('set.keys.rotate')}
          </Button>
        </Head>
        {/* side by side, half each, when there is room */}
        <div className="grid gap-2 sm:grid-cols-2 sm:gap-3">
          <CopyField label={t('set.pubkey')} value={local.publicKey} copyLabel={t('set.copyPub')} />
          <CopyField label={t('set.shortid')} value={local.shortId} copyLabel={t('set.copyShort')} />
        </div>
      </section>

      {/* a server name is the target's own until there is a target */}
      {local.handshakeTarget && (
        <section className="flex flex-col gap-3 p-4">
          <Head title={t('set.advanced')} hint={t('set.advanced.hint')} />
          {/* a new key when the entry changes, so the form starts from what it has */}
          <ServerName key={`${local.sni}|${local.sniCustom}`} node={local} locked={false} onSave={onChangeSni} />
        </section>
      )}

      </Card>
    </div>
  )
}
