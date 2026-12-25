import { useEffect, useId, useState, type ReactNode } from 'react'
import { useLang, type MsgKey } from '../i18n'
import type { Login, ProbeResult, RemoveRequest } from '../lib/api'
import { KeyRound, TriangleAlert } from './icons'
import { Checkbox, Choice, Field, Input, Textarea, cx } from './ui'

export interface LoginForm {
  sshPort: string
  sshUser: string
  method: 'password' | 'key'
}

/**
 * The secrets as they are typed: one object, written in place and never copied, for one submission; never persisted.
 * They are in no prop and no state of their own: the element tree keeps old copies of both until something above
 * renders again, which may be never, and a password in one would outlive its dialog.
 */
export interface Secrets {
  password: string
  privateKey: string
  passphrase: string
}

export const noSecrets = (): Secrets => ({ password: '', privateKey: '', passphrase: '' })

export function wipe(s: Secrets) {
  s.password = s.privateKey = s.passphrase = ''
}

/** The secrets of one dialog, gone when it closes. */
export function useSecrets(): Secrets {
  const [secrets] = useState(noSecrets)
  useEffect(() => () => wipe(secrets), [])
  return secrets
}

export const emptyLogin = (sshPort = 22, sshUser = 'root'): LoginForm => ({
  sshPort: String(sshPort || 22),
  sshUser: sshUser || 'root',
  method: 'password',
})

/** What is wrong with the login, as the key of the message to show, or null. */
export function loginError(f: LoginForm, s: Secrets): MsgKey | null {
  const port = Number(f.sshPort)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return 'login.errPort'
  if (!f.sshUser.trim()) return 'login.errUser'
  if (f.method === 'password' && !s.password) return 'login.errPassword'
  if (f.method === 'key' && !s.privateKey.trim()) return 'login.errKey'
  return null
}

/** The login to send: only the secret that was chosen. */
export function toLogin(f: LoginForm, s: Secrets, hostKey: string): Login {
  const login: Login = { sshPort: Number(f.sshPort), sshUser: f.sshUser.trim(), hostKey }
  if (f.method === 'password') login.password = s.password
  else {
    login.privateKey = s.privateKey
    if (s.passphrase) login.passphrase = s.passphrase
  }
  return login
}

/**
 * Empties the fields that hold a secret in a form, in the page itself. The element tree keeps the elements it
 * rendered for a while after they are gone, and an element keeps what was typed into it, so a field that has
 * done its work is emptied rather than left to be collected.
 */
export function clearSecrets(root: ParentNode | null) {
  root?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[type="password"], textarea').forEach((el) => {
    el.value = ''
  })
}

/** A removal that signs in to the server and takes the agent off it. */
export const removeWithLogin = (f: LoginForm, s: Secrets, hostKey: string): RemoveRequest => ({ login: toLogin(f, s, hostKey) })

/** A removal that only forgets the node and leaves the server as it is. The hub wants a login or this, never neither. */
export const forgetOnly = (): RemoveRequest => ({ force: true })

const METHODS = [
  ['password', 'login.password'],
  ['key', 'login.privateKey'],
] as const

/** SSH port, user and a password or private key, laid out on a 6-column grid. */
export function LoginFields({
  form,
  onChange,
  secrets,
  host,
  afterHost,
}: {
  form: LoginForm
  onChange: (f: LoginForm) => void
  /** Written in place as the fields are typed in, and read back when they are shown again. */
  secrets: Secrets
  /** A host field to put in front of the port, on the same row. */
  host?: ReactNode
  /** A line under the host and port row. */
  afterHost?: ReactNode
}) {
  const { t } = useLang()
  const methodId = useId()
  const set = (k: keyof LoginForm) => (e: { target: { value: string } }) => onChange({ ...form, [k]: e.target.value })
  // the field itself shows what is typed; a value prop would put the secret in the element tree
  const secret = (k: keyof Secrets) => ({
    ref: (el: HTMLInputElement | HTMLTextAreaElement | null) => {
      if (el && el.value !== secrets[k]) el.value = secrets[k]
    },
    onChange: (e: { target: { value: string } }) => {
      secrets[k] = e.target.value
    },
  })
  // what is typed here is Latin (names, numbers, keys), so it reads left to right in a right-to-left page too
  return (
    <>
      {host}
      <Field label={t('login.sshPort')} className="col-span-2">
        {(p) => <Input {...p} dir="ltr" className="font-mono" required type="number" min={1} max={65535} value={form.sshPort} onChange={set('sshPort')} />}
      </Field>
      {afterHost}
      <Field label={t('login.username')} className={host ? 'col-span-3' : 'col-span-4'}>
        {(p) => <Input {...p} dir="ltr" className="font-mono" required value={form.sshUser} onChange={set('sshUser')} spellCheck={false} autoCapitalize="off" />}
      </Field>
      <div className={cx('flex flex-col gap-1.5', host ? 'col-span-3' : 'col-span-6')}>
        <span id={methodId} className="text-sm font-medium text-muted-foreground">
          {t('login.with')}
        </span>
        <Choice
          labelledBy={methodId}
          value={form.method}
          options={METHODS.map(([m, label]) => [m, t(label)])}
          onChange={(m) => onChange({ ...form, method: m })}
        />
      </div>
      {form.method === 'password' ? (
        <Field label={t('login.password')} className="col-span-6">
          {(p) => <Input {...p} dir="ltr" required type="password" {...secret('password')} autoComplete="new-password" />}
        </Field>
      ) : (
        <>
          <Field label={t('login.privateKey')} hint={t('login.keyHint')} className="col-span-6">
            {(p) => (
              <Textarea
                {...p}
                dir="ltr"
                required
                {...secret('privateKey')}
                spellCheck={false}
                autoComplete="off"
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              />
            )}
          </Field>
          <Field label={t('login.passphrase')} hint={t('login.passphraseHint')} className="col-span-6">
            {(p) => <Input {...p} dir="ltr" type="password" {...secret('passphrase')} autoComplete="new-password" />}
          </Field>
        </>
      )}
    </>
  )
}

/** A first key is trusted and pinned, like ssh does; only a key that changed stops to ask. */
export const keyNeedsTrust = (p: ProbeResult) => p.status === 'changed'

/** A changed key needs the box ticked. */
export const keyTrusted = (p: ProbeResult, acked: boolean) => p.status !== 'changed' || acked

/** The warning for a host key that differs from the pinned one. */
export function HostKeyCheck({
  host,
  probe,
  acked,
  onAck,
}: {
  host: string
  probe: ProbeResult
  acked: boolean
  onAck: (acked: boolean) => void
}) {
  const { t } = useLang()
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-3 rounded-md border border-warning bg-warning-soft p-3">
        <TriangleAlert className="h-5 w-5 shrink-0 text-warning-text" />
        <p className="text-sm">
          <b dir="ltr">{host}</b> {t('hostkey.changed')}
        </p>
      </div>
      <div dir="ltr" className="flex items-center gap-2 break-all rounded-md bg-surface-alt p-3 font-mono text-xs">
        <KeyRound className="h-4 w-4 shrink-0 text-muted-foreground" />
        {probe.fingerprint}
      </div>
      <label className="flex min-h-[44px] items-center gap-2 text-sm sm:min-h-0">
        <Checkbox checked={acked} onChange={onAck} />
        {t('hostkey.ack')}
      </label>
    </div>
  )
}
