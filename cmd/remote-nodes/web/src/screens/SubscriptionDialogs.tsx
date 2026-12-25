import { Fragment, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { CalendarPopover, DatePicker } from '../components/DatePicker'
import { CalendarDays, InfinityIcon, RotateCcw, Trash2, Undo2 } from '../components/icons'
import { Button, Checkbox, Confirm, Dialog, ErrorBox, Field, Input, Notice, Switch, cx, useToast } from '../components/ui'
import { useErrorText, useLang, type MsgKey, type T } from '../i18n'
import { ApiError, MAX_NAME_LENGTH, subscriptions, type PlaceId, type Subscription, type SubscriptionPatch } from '../lib/api'
import {
  addGigabytes,
  daysFromToday,
  defaultNodeIds,
  editOutlook,
  enabledAt,
  endOfDay,
  extendDay,
  limitText,
  localDay,
  parseLimit,
  quotaTone,
  readQuota,
  today,
  usedPercent,
  type Editable,
  type Place,
} from '../lib/subscriptions'
import { ShareDialog, type ShareTarget } from './ShareDialog'

/** A subscription as the dialogs see it. */
export interface Named {
  id: number
  name: string
}

/** what the Edit dialog needs: the fields it edits, and where it is switched on when the list knows (a node's own list doesn't) */
type EditTarget = Editable &
  Partial<Pick<Subscription, 'nodes' | 'local'>> & {
    /** opened from one place's list: only that place's switch, and whether it is on there */
    here?: { place: Place; on: boolean }
  }

type Modal = { kind: 'add' } | { kind: 'share'; target: ShareTarget } | { kind: 'edit'; sub: EditTarget }

/** The share dialog's target for a subscription the API returned: the places it is on, the router's own entry first. */
export function shareTarget(s: Subscription, places: Place[]): ShareTarget {
  return {
    id: s.id,
    name: s.name,
    places: places.filter((p) => enabledAt(s, p.id)).map((p) => ({ id: p.id, name: p.name, unreachable: p.unreachable })),
  }
}

/** A name field and what to do with it, for adding and for renaming. */
function NameForm({
  id,
  value,
  onChange,
  error,
  onSubmit,
  children,
}: {
  id: string
  value: string
  onChange: (name: string) => void
  /** what is wrong with the name; it replaces the hint */
  error: string | null
  onSubmit: () => void
  children?: ReactNode
}) {
  const { t } = useLang()
  return (
    <form
      id={id}
      className="grid gap-3"
      autoComplete="off"
      // the page words what is wrong itself; the browser's own bubble for a date's min would come first
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <Field label={t('subs.name')} hint={t('subs.add.nameHint')} error={error}>
        {(p) => <Input {...p} dir="auto" value={value} onChange={(e) => onChange(e.target.value)} maxLength={MAX_NAME_LENGTH} />}
      </Field>
      {children}
    </form>
  )
}

/** Fails a save the way the API did: the name already used belongs under the name field, anything else in a box. */
function useSaveErrors() {
  const errorText = useErrorText()
  const [nameError, setNameError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  return {
    nameError,
    error,
    clear: () => {
      setNameError(null)
      setError(null)
    },
    set: (e: unknown) => (e instanceof ApiError && e.code === 'name_taken' ? setNameError(errorText(e)) : setError(errorText(e))),
    setNameError,
  }
}

/** The traffic limit and the end date, as the text of two fields. Read when the form is saved. */
interface QuotaForm {
  gb: string
  day: string
}

/** The two optional fields of a subscription's limits; an empty one means none. */
function QuotaFields({
  form,
  onChange,
  trafficError,
  dateError,
}: {
  form: QuotaForm
  onChange: (next: QuotaForm) => void
  trafficError: string | null
  dateError: string | null
}) {
  const { t } = useLang()
  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,4fr)_minmax(0,6fr)]">
      <Field label={t('subs.quota.traffic')} hint={t('subs.quota.trafficHint')} error={trafficError}>
        {(p) => (
          <div className="flex items-center gap-2">
            <Input
              {...p}
              inputMode="decimal"
              autoComplete="off"
              dir="ltr"
              className="min-w-0 flex-1"
              placeholder={t('subs.quota.none')}
              value={form.gb}
              onChange={(e) => onChange({ ...form, gb: e.target.value })}
            />
            <span className="text-sm text-muted-foreground">{t('subs.quota.trafficUnit')}</span>
          </div>
        )}
      </Field>
      <div className="flex flex-col gap-1.5">
        <Field label={t('subs.quota.date')} hint={t('subs.quota.dateHint')} error={dateError}>
          {(p) => <DatePicker {...p} value={form.day} min={today()} placeholder={t('subs.quota.noEnd')} onChange={(day) => onChange({ ...form, day })} />}
        </Field>
        {/* the usual terms, a click each: from the date set, or from today once it has passed */}
        <div role="group" aria-label={t('subs.quota.presets')} className="flex flex-wrap gap-1.5">
          {([{ days: 30 }, { days: 90 }, { years: 1 }] as const).map((by) => (
            <button key={'days' in by ? by.days : 'y'} type="button" className={CHIP} onClick={() => onChange({ ...form, day: extendDay(form.day, by) })}>
              {'days' in by ? t('subs.quota.plusDays', { n: by.days }) : t('subs.quota.plusYears', { n: by.years })}
            </button>
          ))}
          {form.day !== '' && (
            <button type="button" className={CHIP} onClick={() => onChange({ ...form, day: '' })}>
              {t('subs.quota.noEnd')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

const CHIP = cx(
  'inline-flex min-h-11 items-center rounded-full border border-border px-3 text-xs font-medium text-muted-foreground transition sm:min-h-7 sm:px-2.5',
  'hover:bg-neutral-soft hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary',
)

// Mounted only while open, so each time starts from empty fields.
function AddSubscription({
  nodes,
  left,
  onClose,
  onAdded,
}: {
  /** the places it can be switched on for; null while the list loads */
  nodes: Place[] | null
  /** places left under the limit; null until the limit is known */
  left: number | null
  onClose: () => void
  onAdded: (created: Subscription) => void
}) {
  const { t } = useLang()
  const toast = useToast()
  const [name, setName] = useState('')
  // null until a box is touched: the places that work are ticked, whenever the list arrives
  const [picked, setPicked] = useState<Set<PlaceId> | null>(null)
  const [quota, setQuota] = useState<QuotaForm>({ gb: '', day: '' })
  const [quotaError, setQuotaError] = useState<{ traffic: boolean; date: boolean }>({ traffic: false, date: false })
  const [busy, setBusy] = useState(false)
  const errors = useSaveErrors()
  const ticked = picked ?? new Set<PlaceId>(defaultNodeIds(nodes ?? []))
  // the router's own entry is one of the choices: the words are for places then, and not for nodes alone
  const router = (nodes ?? []).some((n) => n.id === 'router')

  const submit = async () => {
    errors.clear()
    setQuotaError({ traffic: false, date: false })
    const trimmed = name.trim()
    if (!trimmed) return errors.setNameError(t('subs.add.errName'))
    const read = readQuota(quota.gb, quota.day)
    if (read.badLimit || read.badDate) return setQuotaError({ traffic: read.badLimit, date: read.badDate })
    setBusy(true)
    try {
      const on = (nodes ?? []).filter((n) => ticked.has(n.id) && !n.installing).map((n) => n.id)
      const created = await subscriptions.create({
        name: trimmed,
        nodeIds: on.filter((id): id is number => id !== 'router'),
        ...(on.includes('router') && { local: true }),
        ...(read.limit !== null && { trafficLimit: read.limit }),
        ...(read.expiresAt !== null && { expiresAt: read.expiresAt }),
      })
      toast(t('subs.toast.added', { name: created.name }))
      onAdded(created)
    } catch (e) {
      errors.set(e)
      setBusy(false)
    }
  }

  const toggle = (id: PlaceId, on: boolean) => {
    const next = new Set(ticked)
    if (on) next.add(id)
    else next.delete(id)
    setPicked(next)
  }

  return (
    <Dialog
      onClose={onClose}
      title={t('subs.add.title')}
      description={left === null ? undefined : t('subs.add.desc', { n: left })}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="success" type="submit" form="add-subscription" busy={busy}>
            {/* with a place ticked its link is ready at once, and sharing it is the next thing */}
            {(nodes ?? []).some((n) => ticked.has(n.id) && !n.installing) ? t('subs.add.andShare') : t('subs.add')}
          </Button>
        </>
      }
    >
      <NameForm id="add-subscription" value={name} onChange={setName} error={errors.nameError} onSubmit={submit}>
        {nodes && nodes.length === 0 ? (
          <Notice>{t('subs.add.noNodes')}</Notice>
        ) : (
          nodes && (
            <fieldset className="flex flex-col">
              <legend className="mb-1 text-sm font-medium text-muted-foreground">{t(router ? 'subs.add.places' : 'subs.add.nodes')}</legend>
              {nodes.map((n) => (
                <label key={n.id} className={cx('flex min-h-11 items-center gap-2.5 text-sm sm:min-h-8', n.installing && 'cursor-not-allowed text-muted-foreground')}>
                  <Checkbox checked={ticked.has(n.id) && !n.installing} disabled={n.installing} onChange={(on) => toggle(n.id, on)} />
                  <span>
                    <span dir="auto">{n.name}</span>
                    {n.id === 'router' && !n.unreachable && <span className="text-xs text-muted-foreground"> {t('subs.add.noServer')}</span>}
                    {n.unreachable && <span className="text-xs text-muted-foreground"> {t(n.id === 'router' ? 'subs.notWorking' : 'subs.unreachable')}</span>}
                    {n.installing && <span className="text-xs text-muted-foreground"> {t('subs.add.installing')}</span>}
                  </span>
                </label>
              ))}
              <p className="mt-1 text-xs text-muted-foreground">{t(router ? 'subs.add.placesHint' : 'subs.add.nodesHint')}</p>
            </fieldset>
          )
        )}
        <QuotaFields
          form={quota}
          onChange={setQuota}
          trafficError={quotaError.traffic ? t('subs.quota.errTraffic') : null}
          dateError={quotaError.date ? t('subs.quota.errDate') : null}
        />
        {errors.error && <ErrorBox>{errors.error}</ErrorBox>}
      </NameForm>
    </Dialog>
  )
}

/** An instant's day as the date field holds it, or '' for none. */
const dayOf = (iso: string | null): string => (iso ? localDay(iso) : '')

/** A message with some of its holes filled with elements: "Used {used} from {limit}", the numbers in bold. */
function rich(t: T, key: MsgKey, parts: Record<string, ReactNode>): ReactNode[] {
  const holes = Object.fromEntries(Object.keys(parts).map((k) => [k, `{${k}}`]))
  return t(key, holes)
    .split(/(\{\w+\})/)
    .map((piece, i) => {
      const hole = /^\{(\w+)\}$/.exec(piece)?.[1]
      return hole && hole in parts ? <Fragment key={i}>{parts[hole]}</Fragment> : piece
    })
}

/** The blue dot by a label whose field was changed in this edit. */
const Edited = ({ lead = false }: { lead?: boolean }) => (
  <span aria-hidden className={cx('inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-info', !lead && 'ms-1.5')} />
)

/** Inside a field, after what it holds now: what it held before this edit. */
const Was = ({ id, children, className }: { id: string; children: ReactNode; className?: string }) => (
  <span id={id} className={cx('tabular min-w-0 truncate ps-1 text-xs text-muted-foreground', className)}>
    {children}
  </span>
)

/** A field's own Undo, back to what it was. */
const UndoButton = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    onClick={onClick}
    className="me-0.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-[6px] text-muted-foreground hover:bg-neutral-soft hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:h-[26px] sm:w-[26px]"
  >
    <Undo2 className="h-3.5 w-3.5" />
  </button>
)

/** No limit, no end date: the round button beside a field, pressed while it holds nothing. */
const NoneButton = ({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) => (
  <button
    type="button"
    aria-pressed={on}
    aria-label={label}
    title={label}
    onClick={onClick}
    className={cx(
      'inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-full border transition sm:h-9 sm:w-9',
      'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
      on ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-neutral-soft hover:text-foreground',
    )}
  >
    <InfinityIcon className="h-[18px] w-[18px]" />
  </button>
)

// a label beside its field from sm up, over it on a phone; the chips under a field start where it starts
const ROW = 'flex flex-col gap-1.5 sm:flex-row sm:items-start sm:gap-2.5'
const ROW_LABEL = 'flex items-center text-sm font-medium text-muted-foreground sm:min-h-9 sm:w-[72px] sm:shrink-0'
// flex-1 is added where a field sits in a row: in a column it would set the height and undo h-[46px].
// On a phone the border sits outside the 44 px the input or the day button inside gets to fill.
const BOX = 'field-box flex h-[46px] min-w-0 items-center rounded-md border bg-surface-alt text-foreground transition-[border-color,box-shadow] hover:border-border-strong sm:h-9'
const INPUT = 'h-full min-w-0 flex-1 rounded-md bg-transparent pe-1 ps-3 outline-none placeholder:text-muted-foreground'
const CHIPS = 'flex gap-2 sm:ms-[82px]'
const TERM = cx(
  'inline-flex min-h-11 min-w-0 flex-1 items-center justify-center whitespace-nowrap rounded-full border border-border px-1.5 text-sm font-medium text-muted-foreground transition sm:min-h-8',
  'hover:bg-neutral-soft hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
)
const FILL = { ok: 'bg-success', warn: 'bg-warning', bad: 'bg-destructive' }
const USED = { ok: 'text-foreground', warn: 'text-warning-text', bad: 'text-destructive-text' }
const GIGABYTES = [10, 20, 50, 100]
const TERMS = [{ days: 7 }, { days: 30 }, { days: 90 }, { years: 1 }] as const

/**
 * Edit: the name, the traffic limit and the end date, and a reset of the usage, in one go. Every
 * change waits for Save, the reset too, and a changed field says in itself what it was, with an Undo.
 * Only what changed is sent, so an unchanged form asks the hub nothing, and a subscription whose date
 * has passed can be renamed without that date being refused. A stopped one says so under the title,
 * and the line under its traffic or its end date says what starts it again. Deleting asks over the
 * dialog, and Cancel there comes back to the edit as it was.
 */
function EditSubscription({ sub, places, onClose, onChanged }: { sub: EditTarget; /** the places it can be switched on for */ places: Place[]; onClose: () => void; onChanged: () => void }) {
  const { t, fmt } = useLang()
  const toast = useToast()
  const errorText = useErrorText()
  // what the hub holds; a save that went half through moves it on, so trying again sends only the rest
  const [base, setBase] = useState<Editable>(sub)
  const [name, setName] = useState(sub.name)
  const [gb, setGb] = useState(limitText(sub.trafficLimit))
  const [day, setDay] = useState(dayOf(sub.expiresAt))
  const [reset, setReset] = useState(false)
  // where it is switched on: what the hub holds, and what the switches say until Save. Not read from `places`: they may
  // still be loading, and every switch would say off
  const [baseOn, setBaseOn] = useState(
    () => new Set<PlaceId>(sub.here ? (sub.here.on ? [sub.here.place.id] : []) : [...(sub.local?.enabled ? ['router' as const] : []), ...(sub.nodes ?? []).filter((n) => n.enabled).map((n) => n.nodeId)]),
  )
  const [on, setOn] = useState(baseOn)
  const [calendar, setCalendar] = useState(false)
  const [askDelete, setAskDelete] = useState(false)
  const [busy, setBusy] = useState(false)
  const errors = useSaveErrors()
  // what the two infinity buttons bring back when they are pressed again
  const last = useRef({ gb: '', day: '' })
  const dayBox = useRef<HTMLDivElement>(null)
  const dayButton = useRef<HTMLButtonElement>(null)
  const id = useId()

  const now = Date.now()
  const baseLimit = base.trafficLimit > 0 ? base.trafficLimit : null
  const baseDay = dayOf(base.expiresAt)
  const read = parseLimit(gb)
  const limit = read === undefined ? baseLimit : read
  const used = reset ? 0 : base.trafficUsed
  const tone = limit === null ? 'ok' : quotaTone(usedPercent(used, limit))
  const trimmed = name.trim()
  const nameChanged = trimmed !== '' && trimmed !== base.name
  const limitChanged = read !== undefined && read !== baseLimit
  const dayChanged = day !== baseDay
  // a day left as it was ends when the hub says, which for one set by hand may be earlier that day
  const endAt = dayChanged ? (day ? endOfDay(day) : null) : base.expiresAt
  const ended = endAt !== null && Date.parse(endAt) <= now
  const outlook = editOutlook(base, { gb, day, reset }, now)
  const gbText = (bytes: number) => t('subs.edit.gb', { n: Number((bytes / 1e9).toPrecision(6)) })
  const none = (key: MsgKey) => t(key).toLowerCase()
  const limitWas = baseLimit === null ? none('subs.quota.none') : gbText(baseLimit)
  const dayWas = base.expiresAt ? fmt.date(base.expiresAt) : none('subs.quota.noEnd')

  const trafficHint =
    outlook.traffic === 'badLimit' ? { text: t('subs.quota.errTraffic'), tone: 'text-destructive-text' }
    : outlook.traffic === 'stillStopped' ? { text: t('subs.edit.stillStopped'), tone: 'text-warning-text' }
    : outlook.traffic === 'worksAgain' ? { text: t('subs.edit.worksAgain', { name: trimmed || base.name }), tone: 'text-success-text' }
    : outlook.traffic === 'stopsOnSave' ? { text: t('subs.edit.stopsOnSave', { used: fmt.bytes(used) }), tone: 'text-warning-text' }
    : null
  const timeHint =
    outlook.time === 'badDate' ? { text: t('subs.quota.errDate'), tone: 'text-destructive-text' }
    : outlook.time === 'worksAgain' ? { text: t('subs.edit.worksAgain', { name: trimmed || base.name }), tone: 'text-success-text' }
    : null

  const left = endAt === null ? null : daysFromToday(endAt, now)
  const timeReadout =
    endAt === null ? t('subs.quota.noEnd')
    : ended ? t('subs.edit.ended', { ago: fmt.relativeDays(left!) })
    : left! <= 0 ? t('subs.days.today')
    : t('subs.days.leftLong', { n: left! })
  const timeTone = endAt === null ? 'text-muted-foreground' : ended ? 'text-destructive-text' : left! <= 7 ? 'text-warning-text' : 'text-foreground'
  // the terms count on from a day that hasn't passed, else from today
  const future = day !== '' && (endOfDay(day) ?? '') > new Date(now).toISOString()

  const stopped =
    base.stopped === 'limit' && baseLimit !== null ? t('subs.edit.stoppedLimit', { limit: gbText(baseLimit) })
    : base.stopped === 'expired' && base.expiresAt ? t('subs.edit.stoppedExpired', { date: fmt.date(base.expiresAt) })
    : null

  const toggleNoLimit = () => {
    if (gb.trim() === '') return setGb(last.current.gb || limitText(base.trafficLimit) || '10')
    last.current.gb = gb
    setGb('')
  }
  const toggleNoEnd = () => {
    setCalendar(false)
    if (day === '') {
      const back = last.current.day
      return setDay(back && (endOfDay(back) ?? '') > new Date().toISOString() ? back : extendDay('', { days: 30 }))
    }
    last.current.day = day
    setDay('')
  }

  const submit = async () => {
    errors.clear()
    if (!trimmed) return errors.setNameError(t('subs.add.errName'))
    if (outlook.traffic === 'badLimit' || outlook.time === 'badDate') return
    const patch: SubscriptionPatch = {}
    if (trimmed !== base.name) patch.name = trimmed
    if (limitChanged) patch.trafficLimit = read
    if (dayChanged) patch.expiresAt = day === '' ? null : endOfDay(day)
    const patching = Object.keys(patch).length > 0
    const flips = places.filter((p) => on.has(p.id) !== baseOn.has(p.id))
    if (!patching && !reset && flips.length === 0) return onClose()
    setBusy(true)
    let moved = false
    try {
      if (patching) {
        const saved = await subscriptions.update(base.id, patch)
        moved = true
        setBase({ ...base, name: saved.name, trafficLimit: saved.trafficLimit, trafficUsed: saved.trafficUsed, expiresAt: saved.expiresAt, stopped: saved.stopped })
        setName(saved.name)
      }
      if (reset) await subscriptions.resetUsage(base.id)
      for (const p of flips) {
        await subscriptions.setPlace(base.id, p.id, on.has(p.id))
        moved = true
        setBaseOn((was) => {
          const next = new Set(was)
          if (on.has(p.id)) next.add(p.id)
          else next.delete(p.id)
          return next
        })
      }
      const shown = patch.name ?? base.name
      toast(
        !patching && flips.length === 0 ? t('subs.toast.reset', { name: shown })
        : !reset && flips.length === 0 && Object.keys(patch).length === 1 && patch.name !== undefined ? t('subs.toast.renamed', { name: shown })
        : t('subs.toast.saved', { name: shown }),
      )
      onChanged()
      onClose()
    } catch (e) {
      // what did go through is in the list; what didn't stays here to try again
      if (moved) onChanged()
      errors.set(e)
      setBusy(false)
    }
  }

  const deleteButton = (className: string) => (
    <Button variant="ghost" className={cx('text-destructive-text', className)} onClick={() => setAskDelete(true)}>
      <Trash2 className="h-4 w-4" /> {t('subs.edit.delete')}
    </Button>
  )

  return (
    <>
      <Dialog
        onClose={onClose}
        title={t('subs.edit.title', { name: sub.name })}
        description={
          stopped && (
            <span className="inline-flex items-center gap-1.5 text-warning-text">
              <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
              {stopped}
            </span>
          )
        }
        footer={
          <>
            {/* on a phone it sits at the end of the sheet instead, away from Save */}
            {deleteButton('-ms-2 me-auto hidden sm:inline-flex')}
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" type="submit" form="edit-subscription" busy={busy}>
              {t('subs.edit.save')}
            </Button>
          </>
        }
      >
        <form
          id="edit-subscription"
          className="flex flex-col gap-4"
          autoComplete="off"
          noValidate
          onSubmit={(e: FormEvent) => {
            e.preventDefault()
            submit()
          }}
        >
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-name`} className="flex items-center text-sm font-medium text-muted-foreground">
              {t('subs.name')}
              {nameChanged && <Edited />}
            </label>
            <div className={cx(BOX, errors.nameError ? 'border-destructive' : 'border-border-strong')}>
              <input
                id={`${id}-name`}
                dir="auto"
                value={name}
                maxLength={MAX_NAME_LENGTH}
                onChange={(e) => setName(e.currentTarget.value)}
                aria-invalid={errors.nameError ? true : undefined}
                aria-describedby={cx(nameChanged && `${id}-name-was`, errors.nameError && `${id}-name-error`) || undefined}
                className={INPUT}
              />
              {nameChanged && <Was id={`${id}-name-was`}>{t('subs.edit.was', { value: base.name })}</Was>}
              {nameChanged && <UndoButton label={t('subs.edit.undo', { value: base.name })} onClick={() => setName(base.name)} />}
            </div>
            {errors.nameError && (
              <p id={`${id}-name-error`} className="text-xs text-destructive-text">
                {errors.nameError}
              </p>
            )}
          </div>

          {places.length > 0 && (
            <fieldset className="flex flex-col border-t border-border pt-4">
              <legend className="float-start mb-1 w-full text-sm font-semibold">{t('subs.col.places')}</legend>
              {places.map((p) => {
                const checked = on.has(p.id)
                return (
                  <div key={p.id} className="flex min-h-11 items-center gap-3 text-sm sm:min-h-9">
                    <Switch
                      checked={checked}
                      label={t('subs.switch', { name: trimmed || base.name, node: p.name })}
                      onChange={(next) =>
                        setOn((was) => {
                          const set = new Set(was)
                          if (next) set.add(p.id)
                          else set.delete(p.id)
                          return set
                        })
                      }
                    />
                    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                      <span dir="auto">{p.name}</span>
                      {p.unreachable && <span className="text-xs text-destructive-text">{t(p.id === 'router' ? 'subs.notWorking' : 'subs.unreachable')}</span>}
                      {checked && p.unreachable && <span className="text-xs text-muted-foreground">· {t('subs.whenBack')}</span>}
                      {checked !== baseOn.has(p.id) && <Edited />}
                    </span>
                  </div>
                )
              })}
            </fieldset>
          )}

          <section aria-labelledby={`${id}-traffic`} className="flex flex-col gap-2.5 border-t border-border pt-4">
            <div className="flex min-h-8 items-center justify-between gap-3">
              <h3 id={`${id}-traffic`} className="text-sm font-semibold">
                {t('subs.edit.traffic')}
              </h3>
              {/* one button that takes the reset back while it waits for Save */}
              <Button
                variant="ghost"
                size="icon"
                className="-me-2"
                aria-label={reset ? t('subs.edit.undo', { value: fmt.bytes(base.trafficUsed) }) : t('subs.edit.reset')}
                title={reset ? t('subs.edit.undo', { value: fmt.bytes(base.trafficUsed) }) : t('subs.edit.reset')}
                disabled={!reset && base.trafficUsed <= 0}
                onClick={() => setReset(!reset)}
              >
                {reset ? <Undo2 className="h-4 w-4" /> : <RotateCcw className="h-4 w-4" />}
              </Button>
            </div>
            {limit !== null && (
              <div
                role="meter"
                aria-label={t('subs.edit.traffic')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={usedPercent(used, limit)}
                aria-describedby={`${id}-used`}
                className="relative h-2 overflow-hidden rounded-full bg-neutral-soft"
              >
                {/* while a reset waits, the usage it takes away shows striped */}
                {reset && (
                  <span
                    aria-hidden
                    className="absolute inset-y-0 start-0 rounded-full"
                    style={{
                      width: `${Math.min(100, (base.trafficUsed / limit) * 100)}%`,
                      backgroundImage: 'repeating-linear-gradient(135deg, var(--border-strong) 0 2px, transparent 2px 5px)',
                    }}
                  />
                )}
                <span
                  aria-hidden
                  className={cx('absolute inset-y-0 start-0 rounded-full transition-[width] duration-500 motion-reduce:transition-none', FILL[tone])}
                  style={{ width: `${Math.min(100, (used / limit) * 100)}%` }}
                />
              </div>
            )}
            <p id={`${id}-used`} className="tabular -mt-0.5 flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
              {reset && <Edited lead />}
              <span className="whitespace-nowrap">
                {limit !== null
                  ? rich(t, 'subs.edit.usedFrom', {
                      used: <strong className={cx('font-semibold', USED[tone])}>{fmt.bytes(used)}</strong>,
                      limit: <strong className="font-semibold text-foreground">{gbText(limit)}</strong>,
                    })
                  : rich(t, 'subs.edit.used', { used: <strong className="font-semibold text-foreground">{fmt.bytes(used)}</strong> })}
              </span>
              {reset && <Was id={`${id}-used-was`}>{t('subs.edit.was', { value: fmt.bytes(base.trafficUsed) })}</Was>}
            </p>
            <div className={ROW}>
              <label htmlFor={`${id}-limit`} className={ROW_LABEL}>
                {t('subs.edit.limit')}
                {limitChanged && <Edited />}
              </label>
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <div className={cx(BOX, 'flex-1', outlook.traffic === 'badLimit' ? 'border-destructive' : 'border-border-strong')}>
                  <input
                    id={`${id}-limit`}
                    inputMode="decimal"
                    autoComplete="off"
                    dir="ltr"
                    placeholder={t('subs.quota.none')}
                    value={gb}
                    onChange={(e) => setGb(e.currentTarget.value)}
                    aria-invalid={outlook.traffic === 'badLimit' ? true : undefined}
                    aria-describedby={cx(limitChanged && `${id}-limit-was`, trafficHint && `${id}-traffic-hint`) || undefined}
                    className={INPUT}
                  />
                  <span className="shrink-0 pe-2 ps-1 text-sm text-muted-foreground">{t('subs.quota.trafficUnit')}</span>
                  {limitChanged && <Was id={`${id}-limit-was`}>{t('subs.edit.was', { value: limitWas })}</Was>}
                  {limitChanged && <UndoButton label={t('subs.edit.undo', { value: limitWas })} onClick={() => setGb(limitText(base.trafficLimit))} />}
                </div>
                <NoneButton on={gb.trim() === ''} label={t('subs.quota.none')} onClick={toggleNoLimit} />
              </div>
            </div>
            {/* with no limit there is nothing to add to */}
            {gb.trim() !== '' && (
              <div role="group" aria-label={t('subs.edit.addToLimit')} className={CHIPS}>
                {GIGABYTES.map((n) => {
                  const to = addGigabytes(gb, n, baseLimit ?? 0)
                  return (
                    <button key={n} type="button" className={TERM} title={t('subs.edit.plusGbTo', { n, total: gbText(parseLimit(to) ?? 0) })} onClick={() => setGb(to)}>
                      {t('subs.edit.plusGb', { n })}
                    </button>
                  )
                })}
              </div>
            )}
            {trafficHint && (
              <p id={`${id}-traffic-hint`} className={cx('text-xs', trafficHint.tone)}>
                {trafficHint.text}
              </p>
            )}
          </section>

          <section aria-labelledby={`${id}-time`} className="flex flex-col gap-2.5 border-t border-border pt-4">
            <div className="flex min-h-8 items-center justify-between gap-3">
              <h3 id={`${id}-time`} className="text-sm font-semibold">
                {t('subs.edit.endDate')}
              </h3>
              <span className={cx('tabular text-[15px] font-semibold', timeTone)}>{timeReadout}</span>
            </div>
            <div className={ROW}>
              <span id={`${id}-day-label`} className={ROW_LABEL}>
                {t('subs.edit.endsOn')}
                {dayChanged && <Edited />}
              </span>
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <div ref={dayBox} className={cx(BOX, 'flex-1', outlook.time === 'badDate' ? 'border-destructive' : calendar ? 'border-muted-foreground' : 'border-border-strong')}>
                  <button
                    ref={dayButton}
                    id={`${id}-day`}
                    type="button"
                    data-trigger
                    data-value={day}
                    aria-haspopup="dialog"
                    aria-expanded={calendar}
                    aria-labelledby={`${id}-day-label ${id}-day-value`}
                    aria-describedby={cx(dayChanged && `${id}-day-was`, timeHint && `${id}-time-hint`) || undefined}
                    onClick={() => setCalendar(!calendar)}
                    className="tabular flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pe-2.5 ps-3 text-start outline-none hover:bg-neutral-soft"
                  >
                    <span id={`${id}-day-value`} className={cx('shrink-0 whitespace-nowrap', day === '' ? 'text-muted-foreground' : ended && 'text-destructive-text')}>
                      {day === '' ? t('subs.quota.noEnd') : fmt.date(endAt ?? endOfDay(day) ?? day)}
                    </span>
                    {dayChanged ? (
                      <Was id={`${id}-day-was`} className="flex-1 text-end">
                        {t('subs.edit.was', { value: dayWas })}
                      </Was>
                    ) : (
                      <CalendarDays className="ms-auto h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                  </button>
                  {dayChanged && <UndoButton label={t('subs.edit.undo', { value: dayWas })} onClick={() => setDay(baseDay)} />}
                </div>
                <NoneButton on={day === ''} label={t('subs.quota.noEnd')} onClick={toggleNoEnd} />
              </div>
            </div>
            {calendar && (
              <CalendarPopover
                anchor={dayBox}
                value={day}
                saved={baseDay}
                min={today()}
                onPick={(picked) => {
                  setDay(picked)
                  setCalendar(false)
                  dayButton.current?.focus()
                }}
                onClose={(back) => {
                  setCalendar(false)
                  if (back) dayButton.current?.focus()
                }}
              />
            )}
            <div role="group" aria-label={t(future ? 'subs.edit.extend' : 'subs.edit.extendFromToday')} className={CHIPS}>
              {TERMS.map((by) => {
                const to = fmt.date(endOfDay(extendDay(day, by, now)) ?? '')
                const title =
                  'days' in by ? t(future ? 'subs.edit.addDays' : 'subs.edit.daysFromToday', { n: by.days, date: to })
                  : t(future ? 'subs.edit.addYears' : 'subs.edit.yearsFromToday', { n: by.years, date: to })
                return (
                  <button key={'days' in by ? by.days : 'y'} type="button" className={TERM} title={title} onClick={() => setDay(extendDay(day, by))}>
                    {'days' in by ? t('subs.edit.plusDays', { n: by.days }) : t('subs.edit.plusYears', { n: by.years })}
                  </button>
                )
              })}
            </div>
            {timeHint && (
              <p id={`${id}-time-hint`} className={cx('text-xs', timeHint.tone)}>
                {timeHint.text}
              </p>
            )}
          </section>

          {errors.error && <ErrorBox>{errors.error}</ErrorBox>}
          <div className="-mb-1 border-t border-border pt-2 sm:hidden">{deleteButton('-ms-3')}</div>
        </form>
      </Dialog>
      {askDelete && (
        <Confirm
          danger
          title={t('subs.delete.title', { name: base.name })}
          action={t('subs.delete.action')}
          onClose={() => setAskDelete(false)}
          onConfirm={async () => {
            try {
              await subscriptions.remove(base.id)
            } catch (e) {
              // Confirm shows what is thrown, in the server's English unless it is worded here
              throw new Error(errorText(e))
            }
            toast(t('subs.toast.deleted', { name: base.name }))
            onChanged()
            onClose()
          }}
        >
          <p>{t('subs.delete.text')}</p>
        </Confirm>
      )}
    </>
  )
}

/**
 * The dialogs of the subscription screens, and how to open each: add, share and edit. Resetting the
 * usage and deleting are in the Edit dialog.
 * `nodes` are the places to choose from when adding (the nodes, and the router's own entry while it is
 * on) and the names a created subscription's share dialog shows; `onChanged` runs after anything was
 * added, edited, reset or deleted, to reload the list.
 */
export function useSubscriptionDialogs({ nodes, count, max, onChanged }: { nodes: Place[] | null; count: number; max: number; onChanged: () => void }) {
  const [modal, setModal] = useState<Modal | null>(null)
  const close = () => setModal(null)

  const dialogs = modal && (
    <>
      {modal.kind === 'add' && (
        <AddSubscription
          nodes={nodes}
          left={max > 0 ? Math.max(0, max - count) : null}
          onClose={close}
          onAdded={(created) => {
            onChanged()
            // its link is ready at once, so the next thing is to hand it over
            const target = shareTarget(created, nodes ?? [])
            setModal(target.places.length ? { kind: 'share', target } : null)
          }}
        />
      )}
      {modal.kind === 'share' && <ShareDialog target={modal.target} onClose={close} />}
      {modal.kind === 'edit' && <EditSubscription sub={modal.sub} places={modal.sub.here ? [modal.sub.here.place] : modal.sub.nodes ? (nodes ?? []).filter((n) => !n.installing) : []} onClose={close} onChanged={onChanged} />}
    </>
  )

  return {
    dialogs,
    add: () => setModal({ kind: 'add' }),
    share: (target: ShareTarget) => setModal({ kind: 'share', target }),
    edit: (sub: EditTarget) => setModal({ kind: 'edit', sub }),
  }
}
