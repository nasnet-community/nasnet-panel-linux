import { useState } from 'react'
import { Badge, Button, Confirm, Dialog, ErrorBox, Field, Input, Notice, useToast } from '../components/ui'
import { useErrorText, useLang } from '../i18n'
import { local as localApi, type HandshakeCheck, type Local } from '../lib/api'
import { normalizeTarget, validLinkHost } from '../lib/node'
import { Impact, LinksNotice } from './NodeDialogs'

/** Where a changed entry goes. */
type Changed = (fresh: Local) => void

/** What every dialog here gets: the entry as it is, a way out, and where the changed entry goes. */
interface Props {
  local: Local
  onClose: () => void
  onChanged: Changed
}

/** A confirmation's call: the changed entry goes to the page with a toast, a refusal stays in the dialog in the page's words. */
function useApply(onChanged: Changed) {
  const errorText = useErrorText()
  const toast = useToast()
  return (call: () => Promise<Local>, done: string) => async () => {
    let fresh: Local
    try {
      fresh = await call()
    } catch (e) {
      // Confirm shows what is thrown
      throw new Error(errorText(e))
    }
    toast(done)
    onChanged(fresh)
  }
}

/** How many links a change makes new, and that each has to be shared again. */
function LinksImpact({ n }: { n: number }) {
  const { t } = useLang()
  return <Impact n={n}>{t(n ? 'links.some' : 'router.links.none', { n })}</Impact>
}

export function TurnOnDialog({ onClose, onChanged }: Omit<Props, 'local'>) {
  const { t } = useLang()
  const apply = useApply(onChanged)
  return (
    <Confirm title={t('router.on.title')} action={t('router.turnOn')} onClose={onClose} onConfirm={apply(() => localApi.setEnabled(true), t('router.toast.on'))}>
      <p>{t('router.on.text')}</p>
      <p>{t('router.on.note')}</p>
    </Confirm>
  )
}

export function TurnOffDialog({ local, onClose, onChanged }: Props) {
  const { t } = useLang()
  const apply = useApply(onChanged)
  const n = local.subscriptionCount
  return (
    <Confirm danger title={t('router.off.title')} action={t('router.turnOff')} onClose={onClose} onConfirm={apply(() => localApi.setEnabled(false), t('router.toast.off'))}>
      <Impact n={n}>{t(n ? 'router.off.some' : 'router.off.none', { n })}</Impact>
      <p>{t('router.off.note')}</p>
    </Confirm>
  )
}

/** A port of the person's own, or another one at random. The router acts within a minute, and keeps the port it has when another forward on it uses the one given. */
export function RouterPortDialog({ local, onClose, onChanged }: Props) {
  const { t } = useLang()
  const errorText = useErrorText()
  const toast = useToast()
  const [port, setPort] = useState('')
  const [busy, setBusy] = useState<'save' | 'random' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const text = port.trim()
  const n = /^\d{1,5}$/.test(text) ? Number(text) : NaN
  const problem = !text ? null : !(n >= 1 && n <= 65535) ? t('router.port.invalid') : n === local.port ? t('port.same') : null
  const ready = local.canChoosePort && !!text && !problem

  const ask = async (call: () => Promise<Local>, how: 'save' | 'random', done: string) => {
    setBusy(how)
    setError(null)
    try {
      const fresh = await call()
      toast(done)
      onChanged(fresh)
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(null)
    }
  }
  const save = () => ask(() => localApi.choosePort(n), 'save', t('router.toast.portGiven', { port: String(n) }))

  return (
    <Dialog
      onClose={onClose}
      title={t('router.port.title')}
      description={local.port !== null ? t('router.port.desc', { port: String(local.port) }) : undefined}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form="router-port" busy={busy === 'save'} disabled={!ready || !!busy}>
            {t('settings.apply')}
          </Button>
        </>
      }
    >
      <form
        id="router-port"
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready && !busy) void save()
        }}
      >
        <Field label={t('set.port')} error={problem} hint={local.canChoosePort ? t('router.port.hint') : undefined}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              className="font-mono"
              inputMode="numeric"
              value={port}
              onChange={(e) => setPort(e.target.value)}
              disabled={!local.canChoosePort || !!busy}
              placeholder="443"
            />
          )}
        </Field>
        {!local.canChoosePort && <Notice>{t('router.port.old')}</Notice>}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-sm text-muted-foreground">
          <span className="min-w-[180px] flex-1">{t('router.port.note')}</span>
          <Button size="sm" busy={busy === 'random'} disabled={!!busy} onClick={() => void ask(localApi.newPort, 'random', t('router.toast.port'))}>
            {t('router.port.random')}
          </Button>
        </div>
        <LinksImpact n={local.subscriptionCount} />
        {error && <ErrorBox>{error}</ErrorBox>}
      </form>
    </Dialog>
  )
}

export function RotateKeysDialog({ local, onClose, onChanged }: Props) {
  const { t } = useLang()
  const apply = useApply(onChanged)
  return (
    <Confirm danger title={t('router.rotate.title')} action={t('rotate.action')} onClose={onClose} onConfirm={apply(localApi.rotateKeys, t('router.toast.keys'))}>
      <LinksImpact n={local.subscriptionCount} />
      <p>{t('router.rotate.note')}</p>
    </Confirm>
  )
}

/** Stop accepting the old server names kept for links shared before the target changed. */
export function RouterForgetNamesDialog({ local, onClose, onChanged }: Props) {
  const { t } = useLang()
  const apply = useApply(onChanged)
  const names = (local.keptNames ?? []).join(', ')
  return (
    <Confirm
      danger
      title={t('oldNames.title', { names, name: t('router.name') })}
      action={t('oldNames.action')}
      onClose={onClose}
      onConfirm={apply(localApi.forgetOldNames, t('router.toast.oldNames'))}
    >
      <LinksImpact n={local.subscriptionCount} />
      <p>{t('oldNames.note', { names })}</p>
    </Confirm>
  )
}

/** Confirms a new server name (the empty one is the Reality target's own). */
export function RouterServerNameDialog({ local, sni, onClose, onChanged }: Props & { sni: string }) {
  const { t } = useLang()
  const apply = useApply(onChanged)
  return (
    <Confirm title={t('router.sni.title')} action={t('sni.action')} onClose={onClose} onConfirm={apply(() => localApi.settings({ sni }), t('router.toast.sni'))}>
      <p>{sni ? t('sni.now', { sni }) : t('sni.same', { target: local.handshakeTarget.split(':')[0] })}</p>
      <LinksImpact n={local.subscriptionCount} />
    </Confirm>
  )
}

/** What every link carries: a name or address of the person's own, or back to the router's own address. */
export function OwnNameDialog({ local, onClose, onChanged }: Props) {
  const { t } = useLang()
  const errorText = useErrorText()
  const toast = useToast()
  const [name, setName] = useState(local.ownHost)
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const wanted = name.trim().toLowerCase()
  const problem = wanted && !validLinkHost(wanted) ? t('router.name.invalid') : null
  // behind another router, the address links need is that one's
  const auto = local.behindNat ? local.publicAddr : local.domesticAddr
  const ready = !!wanted && !problem && wanted !== local.ownHost

  const save = async (host: string, how: 'save' | 'clear') => {
    setBusy(how)
    setError(null)
    try {
      const fresh = await localApi.settings({ host })
      toast(host ? t('router.toast.name', { name: host }) : t('router.toast.autoAddr'))
      onChanged(fresh)
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(null)
    }
  }

  return (
    <Dialog
      onClose={onClose}
      title={t('router.name.title')}
      description={local.behindNat ? t('router.name.descNat') : local.domesticAddr ? t('router.name.desc', { addr: local.domesticAddr }) : t('router.name.descNoAddr')}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form="own-name" busy={busy === 'save'} disabled={!ready || !!busy}>
            {t('settings.apply')}
          </Button>
        </>
      }
    >
      <form
        id="own-name"
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (ready && !busy) void save(wanted, 'save')
        }}
      >
        <Field label={t('router.name.label')} error={problem} hint={t('router.name.hint')}>
          {(p) => (
            <Input {...p} dir="ltr" className="font-mono" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} autoCapitalize="off" placeholder="home.example.com" />
          )}
        </Field>
        {local.ownHost && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-sm text-muted-foreground">
            <span className="min-w-[180px] flex-1">{auto ? t('router.name.auto', { addr: auto }) : t('router.name.noAuto')}</span>
            <Button size="sm" busy={busy === 'clear'} disabled={!!busy} onClick={() => void save('', 'clear')}>
              {t('router.name.useAuto')}
            </Button>
          </div>
        )}
        <LinksNotice router />
        {error && <ErrorBox>{error}</ErrorBox>}
      </form>
    </Dialog>
  )
}

/** Change the Reality target in steps: type it, have the router check it, then apply it. Or leave the choice to the router. */
export function RouterTargetDialog({ local, onClose, onChanged }: Props) {
  const { t, fmt } = useLang()
  const errorText = useErrorText()
  const toast = useToast()
  const [input, setInput] = useState(local.handshakeTarget)
  const [check, setCheck] = useState<{ target: string; result: HandshakeCheck } | null>(null)
  const [busy, setBusy] = useState<'check' | 'save' | 'choose' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const wanted = normalizeTarget(input)
  // a result is for what was checked, not for what is typed now
  const result = check && check.target === wanted ? check.result : null

  const runCheck = async () => {
    setBusy('check')
    setError(null)
    setCheck(null)
    try {
      setCheck({ target: wanted, result: await localApi.handshakeCheck(wanted) })
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(null)
    }
  }
  const save = async (handshakeTarget: string, how: 'save' | 'choose') => {
    setBusy(how)
    setError(null)
    try {
      const fresh = await localApi.settings({ handshakeTarget })
      toast(handshakeTarget ? t('router.toast.target', { target: handshakeTarget }) : t('router.toast.choosing'))
      onChanged(fresh)
      onClose()
    } catch (e) {
      setError(errorText(e))
      setBusy(null)
    }
  }
  const invalid = !!input.trim() && !wanted
  return (
    <Dialog
      onClose={onClose}
      title={t('hs.title')}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" busy={busy === 'save'} disabled={!result?.ok || wanted === local.handshakeTarget || !!busy} onClick={() => void save(wanted, 'save')}>
            {t('settings.apply')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={t('hs.label')} error={invalid ? t('hs.invalid', { example: 'www.example.com:443' }) : null} hint={t('router.hs.hint', { tls: 'TLS 1.3' })}>
          {(p) => (
            <div className="flex gap-2">
              <Input
                {...p}
                dir="ltr"
                className="font-mono"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && wanted && !busy && void runCheck()}
                spellCheck={false}
                autoCapitalize="off"
                placeholder="www.example.com:443"
              />
              <Button busy={busy === 'check'} disabled={!wanted || !!busy} onClick={runCheck}>
                {result ? t('hs.checkAgain') : t('hs.check')}
              </Button>
            </div>
          )}
        </Field>
        {result && (
          <div role="status" className="flex flex-col gap-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={result.ok ? 'online' : 'danger'}>{result.ok ? t('hs.working') : t('hs.failing')}</Badge>
              {result.ok && <span className="text-xs text-muted-foreground">{t('router.hs.facts', { tls: ['TLS 1.3', 'X25519'].join(' · '), size: fmt.bytes(result.handshakeBytes) })}</span>}
            </div>
            {!result.ok && result.error && <ErrorBox>{result.error}</ErrorBox>}
            {wanted === local.handshakeTarget && <p className="text-xs text-muted-foreground">{t('hs.same')}</p>}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-sm text-muted-foreground">
          <span className="min-w-[180px] flex-1">{t('router.hs.chooseNote')}</span>
          <Button size="sm" busy={busy === 'choose'} disabled={!!busy} onClick={() => void save('', 'choose')}>
            {t('router.hs.choose')}
          </Button>
        </div>
        <LinksNotice router />
        {error && <ErrorBox>{error}</ErrorBox>}
      </div>
    </Dialog>
  )
}
