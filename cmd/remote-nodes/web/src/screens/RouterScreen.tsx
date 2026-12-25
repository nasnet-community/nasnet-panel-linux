import { useRef, useState, type ReactNode } from 'react'
import { PlaceSkeleton } from '../components/skeletons'
import { Activity, History, ChevronLeft, KeyRound, Power, RefreshCw, SettingsIcon, Users } from '../components/icons'
import { EventsTab } from './EventsTab'
import { RouteLink } from '../components/link'
import { Badge, Button, Card, ErrorBox, Tabs, useToast } from '../components/ui'
import { useConfigState } from '../hooks/useConfig'
import { usePoll } from '../hooks/usePoll'
import { navigate, type NodeTab } from '../hooks/useRoute'
import { useErrorText, useLang, type MsgKey } from '../i18n'
import { local as localApi, type Local } from '../lib/api'
import { routerDown, routerHealth, routerNotes, type RouterAct } from '../lib/router'
import { AttentionList, type AttentionItem } from './Attention'
import { PlaceSubscriptions } from './NodeSubscriptionsTab'
import { RouteDialog } from './LeavesThrough'
import { RouterPortDialog, OwnNameDialog, RotateKeysDialog, RouterForgetNamesDialog, RouterServerNameDialog, RouterTargetDialog, TurnOffDialog, TurnOnDialog } from './RouterDialogs'
import { RouterSettingsTab } from './RouterSettingsTab'
import { RouterStatusTab } from './RouterStatusTab'

type Modal = { kind: 'on' | 'off' | 'port' | 'rotate' | 'forget' | 'name' | 'target' } | { kind: 'sni'; sni: string } | { kind: 'route'; outboundId: number; target: string }

/** What Local node is, for a router that has it switched off, with the way to switch it on. */
export function RouterIntro({ onTurnOn, steps = false }: { onTurnOn: () => void; steps?: boolean }) {
  const { t } = useLang()
  return (
    <div className="flex flex-col gap-3">
      <p className="max-w-2xl text-sm text-muted-foreground">{t('router.intro')}</p>
      {steps && (
        <ol className="grid gap-3 text-sm sm:grid-cols-3">
          {([1, 2, 3] as const).map((n) => (
            <li key={n} className="flex gap-2.5">
              <span className="tabular flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-neutral-soft text-xs font-semibold">{n}</span>
              <span>
                <b className="block font-medium">{t(`router.step${n}.title` as MsgKey)}</b>
                <span className="text-muted-foreground">{t(`router.step${n}.text` as MsgKey)}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      <div>
        <Button variant="primary" onClick={onTurnOn}>
          {t('router.turnOn')}
        </Button>
      </div>
    </div>
  )
}

/** The page of the router's own entry: a way back, its header card, what is in the way, and the tabs a node has. */
export function RouterScreen({ tab }: { tab: NodeTab }) {
  const { t, fmt } = useLang()
  const errorText = useErrorText()
  const toast = useToast()
  const config = useConfigState()
  const [modal, setModal] = useState<Modal | null>(null)
  // the router's script runs every minute, so a start is watched more closely than a steady state
  const pace = useRef(5000)
  const detail = usePoll(localApi.get, pace.current)
  const local = detail.data
  pace.current = local?.state === 'starting' ? 2000 : 5000

  // a change answers with the entry as it is afterwards; a poll already on its way may be older, so it is asked for again
  const take = (fresh: Local) => {
    detail.setData(fresh)
    void detail.reload()
    config.reload()
  }
  const close = () => setModal(null)

  const back = (
    <RouteLink to={{ page: 'root', tab: 'nodes' }} className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      <ChevronLeft className="h-4 w-4 rtl-flip" />
      {t('node.all')}
    </RouteLink>
  )
  if (!local) {
    return (
      <div className="flex flex-col gap-5">
        {back}
        {detail.error != null ? <ErrorBox>{errorText(detail.error)}</ErrorBox> : <PlaceSkeleton />}
      </div>
    )
  }

  const entry = config.data?.entry ?? null
  const h = routerHealth(local, entry, t)
  const tabIcon = 'h-4 w-4 shrink-0'
  const tabs: [NodeTab, string, ReactNode][] = [
    ['status', t('tabs.status'), <Activity className={tabIcon} />],
    ['subscriptions', t('tabs.subscriptions'), <Users className={tabIcon} />],
    ['events', t('tabs.events'), <History className={tabIcon} />],
    ['settings', t('tabs.settings'), <SettingsIcon className={tabIcon} />],
  ]
  const acts: Record<RouterAct, () => void> = {
    setName: () => setModal({ kind: 'name' }),
    setTarget: () => setModal({ kind: 'target' }),
    openFirstPage: () => navigate({ page: 'root', tab: 'nodes' }),
    openSubs: () => navigate({ page: 'router', tab: 'subscriptions' }),
    linksShared: () => void localApi.linksShared().then(take, (e) => toast(errorText(e), 'error')),
  }
  const notes: AttentionItem[] = routerNotes(local, entry, t).map((note) => ({
    tone: note.tone,
    title: note.title,
    detail: note.detail,
    acts: note.acts.map((a) => ({ label: t(`router.act.${a.id}` as MsgKey), primary: a.primary, run: acts[a.id] })),
  }))

  return (
    <div className="flex flex-col gap-5">
      {back}

      <Card className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="min-w-0 max-w-full truncate text-lg font-semibold">{t('router.name')}</h1>
            <Badge tone={h.tone}>{h.label}</Badge>
          </div>
          {local.enabled && (
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              {local.host && (
                <span dir="ltr" className="break-all font-mono">
                  {local.host}
                </span>
              )}
              {local.port !== null && <span>{t('node.port', { port: String(local.port) })}</span>}
              {local.xrayVersion && <span dir="ltr">Xray {local.xrayVersion}</span>}
              {local.state === 'working' && local.uptimeSec > 0 && <span>{t('node.up', { time: fmt.duration(local.uptimeSec) })}</span>}
            </div>
          )}
        </div>
        {local.enabled && (
          <div role="group" aria-label={t('router.actions')} className="flex flex-wrap gap-2">
            <Button size="sm" title={t('router.menu.linksHint')} onClick={() => setModal({ kind: 'port' })}>
              <RefreshCw className="h-3.5 w-3.5" /> {t('router.menu.port')}
            </Button>
            <Button size="sm" title={t('router.menu.linksHint')} onClick={() => setModal({ kind: 'rotate' })}>
              <KeyRound className="h-3.5 w-3.5" /> {t('menu.rotateKeys')}
            </Button>
            <Button size="sm" variant="danger" onClick={() => setModal({ kind: 'off' })}>
              <Power className="h-3.5 w-3.5" /> {t('router.set.off.action')}
            </Button>
          </div>
        )}
      </Card>

      {detail.error != null && <ErrorBox>{errorText(detail.error)}</ErrorBox>}

      {!local.enabled ? (
        <Card className="p-4">
          <RouterIntro steps onTurnOn={() => setModal({ kind: 'on' })} />
        </Card>
      ) : (
        <>
          <AttentionList list={notes} />

          <Tabs vertical tight label={t('router.tabs')} idBase="router" tabs={tabs} value={tab} onChange={(next) => navigate({ page: 'router', tab: next })}>
          <div role="tabpanel" id="router-panel" aria-labelledby={`router-${tab}`}>
            {tab === 'subscriptions' && <PlaceSubscriptions place={{ id: 'router', name: t('router.name'), down: routerDown(local), usage: local.usage }} />}
            {tab === 'status' && <RouterStatusTab local={local} />}
            {tab === 'events' && <EventsTab events={local.events} />}
        {tab === 'settings' && (
              <RouterSettingsTab
                local={local}
                onChangeName={() => setModal({ kind: 'name' })}
                onNewPort={() => setModal({ kind: 'port' })}
                onChangeTarget={() => setModal({ kind: 'target' })}
                onRotate={() => setModal({ kind: 'rotate' })}
                onForgetNames={() => setModal({ kind: 'forget' })}
                onChangeSni={(sni) => setModal({ kind: 'sni', sni })}
                onRoute={(outboundId, target) => setModal({ kind: 'route', outboundId, target })}
              />
            )}
          </div>
          </Tabs>
        </>
      )}

      {modal?.kind === 'on' && <TurnOnDialog onClose={close} onChanged={take} />}
      {modal?.kind === 'off' && <TurnOffDialog local={local} onClose={close} onChanged={take} />}
      {modal?.kind === 'port' && <RouterPortDialog local={local} onClose={close} onChanged={take} />}
      {modal?.kind === 'rotate' && <RotateKeysDialog local={local} onClose={close} onChanged={take} />}
      {modal?.kind === 'forget' && <RouterForgetNamesDialog local={local} onClose={close} onChanged={take} />}
      {modal?.kind === 'name' && <OwnNameDialog local={local} onClose={close} onChanged={take} />}
      {modal?.kind === 'target' && <RouterTargetDialog local={local} onClose={close} onChanged={take} />}
      {modal?.kind === 'sni' && <RouterServerNameDialog local={local} sni={modal.sni} onClose={close} onChanged={take} />}
      {modal?.kind === 'route' && (
        <RouteDialog title={t('via.title.router')} place={t('router.name')} target={modal.target} call={async () => take(await localApi.route(modal.outboundId))} onClose={close} />
      )}
    </div>
  )
}
