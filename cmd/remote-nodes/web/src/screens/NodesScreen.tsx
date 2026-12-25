import { useEffect, useRef, useState } from 'react'
import { CardsSkeleton } from '../components/skeletons'
import { ChevronRight, PlaceIcon, Plus, RemoteNodesLogo } from '../components/icons'
import { useJobs } from '../components/jobs'
import { RouteLink } from '../components/link'
import { Bar, Button, Card, ErrorBox, StatusDot, UpdateChip } from '../components/ui'
import { usePoll } from '../hooks/usePoll'
import { navigate } from '../hooks/useRoute'
import { useConfig } from '../hooks/useConfig'
import { useErrorText, useLang } from '../i18n'
import { api, local as localApi, type AppConfig, type InstallForm, type Node } from '../lib/api'
import { health } from '../lib/health'
import { isUnfinished } from '../lib/install'
import { jobStep, stepLabel, stepPercent } from '../lib/jobs'
import { onRetry, takeRetry } from '../lib/retry'
import { AddNodeDialog } from './AddNodeDialog'
import { RouterCard } from './RouterCard'
import { TurnOnDialog } from './RouterDialogs'
import { UnfinishedDialogs, UnfinishedList, type UnfinishedModal } from './Unfinished'

/** How far an install has got, from the job when the tray has it (in the page's words), else from the node. */
function InstallProgress({ node }: { node: Node }) {
  const { t, fmt } = useLang()
  const jobs = useJobs()
  const xray = useConfig()?.xray
  const i = node.installing!
  const job = jobs.get(i.jobId)
  const running = job?.steps.find((s) => s.state === 'running')
  const { n, m } = job ? jobStep(job) : { n: i.step, m: i.steps }
  const label = stepLabel(t, running ?? { key: i.key, name: i.label }, xray)
  const pct = running ? stepPercent(running.detail) : i.percent
  const text = [t('job.step', { n, m }), label, pct === null ? '' : fmt.percent(pct)].filter(Boolean).join(' · ')
  return (
    <div className="flex flex-col gap-1.5">
      <Bar pct={pct ?? (m ? ((n - 1) / m) * 100 : 0)} />
      <div dir="auto" className="text-xs text-muted-foreground">
        {text}
      </div>
    </div>
  )
}

function NodeCard({ node }: { node: Node }) {
  const { t, fmt } = useLang()
  const jobs = useJobs()
  const h = health(node, t, fmt)
  const u = node.usage
  const started = node.installing ? jobs.get(node.installing.jobId)?.startedAt : undefined
  const num = (text: string) => <b className="text-lg font-semibold text-foreground">{text}</b>
  return (
    // min-w-0, or a long name or address makes the card wider than a narrow phone
    <div className="relative min-w-0">
      <RouteLink to={{ page: 'node', id: node.id }} className="group block h-full">
        <Card className="flex h-full flex-col gap-3 p-4 transition group-hover:border-border-strong">
          <div className="flex items-start gap-3 pe-8">
            <PlaceIcon />
            <div className="min-w-0 flex-1">
              <div dir="auto" className="truncate font-semibold rtl:text-right">
                {node.name}
              </div>
              <div dir="ltr" className="truncate font-mono text-xs text-muted-foreground rtl:text-right">
                {node.host}
              </div>
            </div>
          </div>
          {node.installing ? (
            <InstallProgress node={node} />
          ) : (
            <div className="tabular flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm text-muted-foreground">
              {u.live && node.subscriptionCount > 0 ? (
                <span>
                  {num(fmt.num(u.online))} {t('node.onlineOf', { total: node.subscriptionCount })}
                </span>
              ) : (
                <span>
                  {num(fmt.num(node.subscriptionCount))} {t('node.subscriptions', { n: node.subscriptionCount })}
                </span>
              )}
              <span>
                {num(fmt.bytes(u.todayUp + u.todayDown))} {t('time.today')}
              </span>
            </div>
          )}
          <div className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {node.installing ? (
              started && <span>{t('node.started', { ago: fmt.relative(started) })}</span>
            ) : (
  null
            )}
            {(node.updates.agent || node.updates.xray) && <UpdateChip>{t('node.updateAvailable')}</UpdateChip>}
            <ChevronRight className="ms-auto h-4 w-4 text-muted-foreground transition-colors group-hover:text-foreground rtl-flip" />
          </div>
        </Card>
      </RouteLink>
      {/* outside the link: the dot is a button of its own */}
      <StatusDot tone={h.tone} label={h.label} reason={h.reason} busy={!!node.installing} className="absolute end-2 top-2" />
    </div>
  )
}

/** The dashed box after the last node that adds one. At the cap it stays focusable, so the reason shows for keyboards and touch as well as the mouse. */
function AddNodeTile({ full, max, onAdd }: { full: boolean; max: number; onAdd: () => void }) {
  const { t } = useLang()
  return (
    <div className="group relative">
      <button
        type="button"
        aria-disabled={full || undefined}
        aria-describedby={full ? 'cap-tip' : undefined}
        onClick={onAdd}
        className="flex h-full min-h-28 w-full flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border-strong p-4 text-sm font-medium text-muted-foreground transition hover:border-success hover:text-success-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:border-border-strong aria-disabled:hover:text-muted-foreground"
      >
        <Plus className="h-5 w-5" /> {t('nodes.add')}
      </button>
      {full && (
        <div
          id="cap-tip"
          role="tooltip"
          className="absolute inset-x-0 top-full z-30 mt-1.5 hidden rounded-md border border-border-strong bg-surface px-3 py-2.5 text-sm leading-normal shadow-lg group-focus-within:block group-hover:block"
        >
          <b>{t('nodes.limit.title', { max })}</b> {t('nodes.limit.why')}
        </div>
      )}
    </div>
  )
}

/**
 * The Nodes tab: the node cards, a dashed box after them that adds one and explains the cap once it is reached, the dialog that adds one, and below
 * them the installs that didn't finish, which are no nodes and don't count.
 */
export function NodesScreen({ config, onChanged }: { config: AppConfig | null; onChanged: () => void }) {
  const { t } = useLang()
  const errorText = useErrorText()
  // an install moves every few seconds; otherwise the list can idle
  const pace = useRef(10000)
  const { data: all, error, loading, reload } = usePoll(api.nodes, pace.current)
  pace.current = all?.some((n) => n.installing) ? 2000 : 10000
  // the router's own entry: its start is watched more closely, as the router's script runs every minute
  const routerPace = useRef(10000)
  const router = usePoll(localApi.get, routerPace.current)
  routerPace.current = router.data?.state === 'starting' ? 2000 : 10000
  const [turningOn, setTurningOn] = useState(false)
  const nodes = all?.filter((n) => !isUnfinished(n)) ?? null
  const unfinished = all?.filter(isUnfinished) ?? []
  const [adding, setAdding] = useState(false)
  // Try again: what a failed install was asked for, and a new dialog for it each time
  const [initial, setInitial] = useState<InstallForm | null>(null)
  const [opened, setOpened] = useState(0)
  const [modal, setModal] = useState<UnfinishedModal | null>(null)

  const max = config?.maxNodes ?? 0
  const count = nodes?.length ?? config?.nodeCount ?? 0
  const full = max > 0 && count >= max
  const add = () => {
    if (full) return
    setInitial(null)
    setOpened((n) => n + 1)
    setAdding(true)
  }

  // a Try again from the job tray or a node page lands here
  useEffect(() => {
    const take = () => {
      const form = takeRetry()
      if (!form) return
      setInitial(form)
      setOpened((n) => n + 1)
      setAdding(true)
    }
    take()
    return onRetry(take)
  }, [])

  return (
    <div className="flex flex-col gap-5">
      {error != null && <ErrorBox>{errorText(error)}</ErrorBox>}
      {loading && !nodes && <CardsSkeleton />}

      {nodes && nodes.length === 0 && router.data && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <RouterCard local={router.data} entry={config?.entry ?? null} alone onTurnOn={() => setTurningOn(true)} />
        </div>
      )}

      {nodes && nodes.length === 0 && (
        <Card className="flex flex-col items-center gap-3 px-6 py-14 text-center">
          <RemoteNodesLogo size={48} />
          <h2 className="text-base font-semibold">{t('nodes.empty.title')}</h2>
          <p className="max-w-md text-sm text-muted-foreground">{t('nodes.empty.text')}</p>
          <Button variant="success" onClick={add}>
            <Plus className="h-4 w-4" /> {t('nodes.addFirst')}
          </Button>
        </Card>
      )}

      {nodes && nodes.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {router.data && <RouterCard local={router.data} entry={config?.entry ?? null} alone={false} onTurnOn={() => setTurningOn(true)} />}
          {nodes.map((n) => (
            <NodeCard key={n.id} node={n} />
          ))}
          <AddNodeTile full={full} max={max} onAdd={add} />
        </div>
      )}

      {unfinished.length > 0 && <UnfinishedList nodes={unfinished} onAct={setModal} />}
      <UnfinishedDialogs
        modal={modal}
        onClose={() => setModal(null)}
        onEnded={() => {
          void reload()
          onChanged()
        }}
      />

      {turningOn && (
        <TurnOnDialog
          onClose={() => setTurningOn(false)}
          onChanged={(fresh) => {
            router.setData(fresh)
            void router.reload()
            onChanged()
          }}
        />
      )}

      <AddNodeDialog
        key={opened}
        open={adding}
        initial={initial}
        nodes={all}
        onClose={() => setAdding(false)}
        onStarted={() => {
          void reload()
          onChanged()
        }}
        onInstalled={() => {
          void reload()
          onChanged()
        }}
        onOpenNode={(id) => {
          setAdding(false)
          navigate({ page: 'node', id })
        }}
      />
    </div>
  )
}
