// The page's building blocks, drawn by @nasnet-community/ui, the panel's design system. The
// screens call these under the names and props they always had; each one hands the work to the
// design system's component and adds only what the page needs on top: 44 px tap targets on
// phones, the page's own words for close buttons, and errors that keep a dialog open.
import { useEffect, useId, useLayoutEffect, useMemo, useState, type FocusEvent, type InputHTMLAttributes, type MouseEvent, type PointerEvent, type ReactNode, type Ref, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import {
  Alert,
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge as UIBadge,
  Button as UIButton,
  Card as UICard,
  Checkbox as UICheckbox,
  ConfirmDialog,
  Dialog as UIDialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Disclosure as UIDisclosure,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input as UIInput,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  Spinner as UISpinner,
  StatusDot as UIStatusDot,
  Switch as UISwitch,
  Tabs as UITabs,
  TabsList,
  TabsTrigger,
  Textarea as UITextarea,
  ToggleGroup,
  ToggleGroupItem,
  ToastCard,
  Toaster,
  buttonVariants,
  cn,
  fieldClasses,
  useAppliedTheme,
  type ButtonProps as UIButtonProps,
} from '@nasnet-community/ui'
import qrcode from 'qrcode-generator'
import { toast as sonner } from 'sonner'
import { useLang } from '../i18n'
import { Check, Copy, Download, Info, Plus, TriangleAlert } from './icons'

/** Joins class names; later ones win where two set the same thing. */
export const cx = cn

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success'
type Size = 'md' | 'sm' | 'icon' | 'xs'

const VARIANTS: Record<Variant, UIButtonProps['variant']> = {
  primary: 'default',
  secondary: 'secondary',
  ghost: 'ghost',
  danger: 'destructive',
  // adds something: the panel's green
  success: 'success',
}

// the design system's sizes on desktops; phones get 44 px targets
const SIZES: Record<Size, [UIButtonProps['size'], string]> = {
  md: ['default', 'max-sm:h-11 max-sm:px-4'],
  sm: ['sm', 'max-sm:h-11 max-sm:px-3'],
  icon: ['icon-sm', 'max-sm:size-11'],
  xs: ['xs', 'max-sm:h-8'],
}

// the design system's bright green leaves white text at 2.3:1, and its red in the dark at 3.8:1; these are 5:1
const DEEPER: Partial<Record<Variant, string>> = {
  success: 'bg-[#15803d] hover:bg-[#166534]',
  danger: 'dark:bg-[#dc2626] dark:hover:bg-[#b91c1c]',
}

export type ButtonProps = Omit<UIButtonProps, 'variant' | 'size'> & {
  variant?: Variant
  size?: Size
  /** shows a spinner and keeps it from being pressed again */
  busy?: boolean
}

/** A button's classes, for the few things that can't be a Button (a link that looks like one). */
export const btn = (variant: Variant = 'secondary', size: Size = 'md', className?: string) =>
  cn(buttonVariants({ variant: VARIANTS[variant], size: SIZES[size][0] }), SIZES[size][1], DEEPER[variant], className)

export function Button({ variant = 'secondary', size = 'md', busy = false, className, ...rest }: ButtonProps) {
  return <UIButton variant={VARIANTS[variant]} size={SIZES[size][0]} loading={busy} className={cn(SIZES[size][1], DEEPER[variant], className)} {...rest} />
}

/** A field's look, for a control the design system doesn't have. */
export const FIELD = fieldClasses

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <UIInput className={cn('max-sm:h-11', className)} {...rest} />
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  return <UITextarea className={cn('min-h-[88px] font-mono text-xs', className)} {...rest} />
}

/** A native select in the design system's field look: on phones it opens the system's own picker. */
export function Select({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(fieldClasses, 'h-9 px-3 max-sm:h-11', className)} {...rest} />
}

/** What a Field hands its control, so the label, hint and error are tied to it. */
export interface FieldProps {
  id: string
  'aria-describedby'?: string
  'aria-invalid'?: true
}

/** A labelled form field; the label, hint and error are tied to the one control it renders. */
export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: ReactNode
  hint?: ReactNode
  error?: string | null | false
  children: (p: FieldProps) => ReactNode
  className?: string
}) {
  const id = useId()
  const note = error || hint
  return (
    <div data-slot="field" className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={id} className="text-muted-foreground">
        {label}
      </Label>
      {children({ id, 'aria-describedby': note ? `${id}-n` : undefined, 'aria-invalid': error ? true : undefined })}
      {note && (
        <p id={`${id}-n`} className={cn('text-sm', error ? 'text-destructive-text' : 'text-muted-foreground')}>
          {note}
        </p>
      )}
    </div>
  )
}

/** The design system's card: its border, radius, surface and shadow. What goes inside sets its own padding. */
export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <UICard className={cn('block gap-0 p-0', className)}>{children}</UICard>
}

export type Tone = 'online' | 'warn' | 'danger' | 'idle' | 'active' | 'muted'

const TONES: Record<Tone, 'success' | 'warning' | 'destructive' | 'neutral'> = {
  online: 'success',
  warn: 'warning',
  danger: 'destructive',
  idle: 'neutral',
  // a user who may connect but has no connection now: plain text, a faded green dot
  active: 'neutral',
  muted: 'neutral',
}

export function Badge({ tone, icon, children, className }: { tone: Tone; /** stands in for the dot */ icon?: ReactNode; children: ReactNode; className?: string }) {
  const dot = tone === 'active' ? <span aria-hidden="true" className="size-1.5 rounded-full bg-success opacity-60" /> : null
  return (
    <UIBadge variant={TONES[tone]} dot={!icon && !dot} className={cn('normal-case tracking-normal', tone === 'active' && 'text-foreground', className)}>
      {icon ?? dot}
      {children}
    </UIBadge>
  )
}

// nasnet-ui's status names for our tones; a busy place (installing) shows as pending, amber
const DOT_STATUS: Record<Tone, string> = {
  online: 'online',
  warn: 'degraded',
  danger: 'offline',
  idle: 'unknown',
  active: 'online',
  muted: 'unknown',
}

/**
 * A popover that explains its trigger: it opens under the mouse, on keyboard focus and on a press. A tap also sends
 * mouse events just before its click, so hovering counts only when a mouse does it, and a press never closes what is open.
 */
function useExplain() {
  const [open, setOpen] = useState(false)
  const trigger = {
    onPointerEnter: (e: PointerEvent<HTMLElement>) => e.pointerType === 'mouse' && setOpen(true),
    onPointerLeave: (e: PointerEvent<HTMLElement>) => e.pointerType === 'mouse' && setOpen(false),
    onFocus: (e: FocusEvent<HTMLElement>) => e.currentTarget.matches(':focus-visible') && setOpen(true),
    onBlur: () => setOpen(false),
    onClick: (e: MouseEvent<HTMLElement>) => {
      // instead of Radix's toggle
      e.preventDefault()
      setOpen(true)
    },
  }
  return { open, setOpen, trigger }
}

/**
 * A place's status as nasnet-ui's blinking status dot (amber while it is busy). Hovering, focusing or tapping it opens a
 * popover with the status and, when there is one, the reason. Keep it outside a link: it is a button.
 */
export function StatusDot({ tone, label, reason, busy, align = 'end', className }: { tone: Tone; label: string; reason?: string; busy?: boolean; /** which edge of the dot the popover lines up with: end for a card's corner, start for the start of a row */ align?: 'start' | 'end'; className?: string }) {
  const { open, setOpen, trigger } = useExplain()
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        {...trigger}
        className={cn('inline-flex size-8 cursor-help items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-info', className)}
      >
        {/* blinks like nasnet-panel's live dots, unless it is idle */}
        <UIStatusDot status={busy ? 'pending' : DOT_STATUS[tone]} pulse={busy || tone !== 'idle'} className="size-2.5" />
        {/* the details, for screen readers without opening the popover */}
        <span className="sr-only">
          {label}
          {reason && `. ${reason}`}
        </span>
      </PopoverTrigger>
      <PopoverContent collisionPadding={8} align={align} className="w-auto max-w-72 p-3 text-sm" onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}>
        <div className="flex items-center gap-2 font-medium">
          <UIStatusDot status={busy ? 'pending' : DOT_STATUS[tone]} />
          {label}
        </div>
        {reason && (
          <p dir="auto" className="mt-1 text-muted-foreground">
            {reason}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}

/**
 * A green Add button with a limit. At the limit it looks disabled but stays focusable, and hovering,
 * focusing or tapping it opens a popover that says why it can't add.
 */
export function CappedAddButton({ label, full, title, why, onAdd }: { label: string; full: boolean; title: string; why: string; onAdd: () => void }) {
  const { open, setOpen, trigger } = useExplain()
  const whyId = useId()
  const button = (
    <button
      type="button"
      aria-disabled={full || undefined}
      aria-describedby={full ? whyId : undefined}
      onClick={full ? undefined : onAdd}
      className={btn('success', 'md', 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-[#15803d]')}
    >
      <Plus className="h-4 w-4" /> {label}
    </button>
  )
  if (!full) return button
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild {...trigger}>
        {button}
      </PopoverTrigger>
      {/* the reason goes with the button, for screen readers that don't open it */}
      <span id={whyId} hidden>
        {title} {why}
      </span>
      <PopoverContent collisionPadding={8} align="end" className="w-[300px] p-3 text-sm leading-normal" onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}>
        <b>{title}</b> {why}
      </PopoverContent>
    </Popover>
  )
}

/**
 * Something small (a badge) that opens a popover with more about it on hover, focus or tap. The
 * popover's text is also read with the trigger, so screen readers get it without opening it.
 */
export function Explained({ children, details }: { children: ReactNode; details: ReactNode }) {
  const { open, setOpen, trigger } = useExplain()
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        {...trigger}
        className="inline-flex max-w-full cursor-help rounded-full text-start outline-none focus-visible:ring-2 focus-visible:ring-info"
      >
        {children}
        <span className="sr-only">. {details}</span>
      </PopoverTrigger>
      <PopoverContent collisionPadding={8} align="start" className="w-auto max-w-80 p-3 text-sm" onOpenAutoFocus={(e) => e.preventDefault()} onCloseAutoFocus={(e) => e.preventDefault()}>
        {details}
      </PopoverContent>
    </Popover>
  )
}

/** A small chip that says an update is waiting. */
export function UpdateChip({ children }: { children: ReactNode }) {
  return (
    <UIBadge variant="outline" className="normal-case tracking-normal text-foreground">
      <Download />
      {children}
    </UIBadge>
  )
}

export function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  label: string
}) {
  // the hit area grows to 44 px on phones; the switch keeps its size
  return (
    <UISwitch
      checked={checked}
      onCheckedChange={onChange}
      disabled={disabled}
      aria-label={label}
      className="relative max-sm:after:absolute max-sm:after:-inset-3.5 max-sm:after:content-['']"
    />
  )
}

export function Spinner({ className }: { className?: string }) {
  // a colour passed in replaces the default
  return <UISpinner size="sm" className={cn('size-4', className ?? 'text-muted-foreground')} />
}

/** A thin bar filled to `pct`. */
export function Bar({ pct, className }: { pct: number; className?: string }) {
  return <Progress aria-hidden="true" tone="success" value={Math.max(2, Math.min(100, pct))} className={cn('block h-1.5 bg-neutral-soft', className)} />
}

// --- dialogs -------------------------------------------------------------------

// what had the focus before the dialog that is closing right now: when another follows it (Add, then Share), it is that one's too
let closing: HTMLElement | null = null

/** Gives the focus back to what opened the dialog. Radix does that only for a trigger of its own, and these open from state. */
function useFocusBack(open: boolean) {
  useLayoutEffect(() => {
    if (!open) return
    const opener = closing ?? (document.activeElement as HTMLElement | null)
    return () => {
      closing ??= opener
      setTimeout(() => {
        closing = null
        // nothing to do when the focus is somewhere already, or the opener went away
        if (opener?.isConnected && document.activeElement === document.body) opener.focus()
      })
    }
  }, [open])
}

const asked = () => document.querySelector('[role="alertdialog"]') !== null

export function Dialog({
  open = true,
  onClose,
  title,
  description,
  children,
  footer,
  wide,
  alert,
  closeLabel,
}: {
  open?: boolean
  onClose: () => void
  title: string
  description?: ReactNode
  children?: ReactNode
  footer?: ReactNode
  wide?: boolean
  /** a question or a warning that needs an answer: screen readers read it at once */
  alert?: boolean
  closeLabel?: string
}) {
  const { t } = useLang()
  useFocusBack(open)
  if (alert) {
    return (
      <AlertDialog open={open} onOpenChange={(o) => !o && onClose()}>
        <AlertDialogContent {...(description ? {} : { 'aria-describedby': undefined })}>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-lg">{title}</AlertDialogTitle>
            {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
          </AlertDialogHeader>
          {children}
          {footer && <AlertDialogFooter className="mt-0">{footer}</AlertDialogFooter>}
        </AlertDialogContent>
      </AlertDialog>
    )
  }
  return (
    <UIDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        size={wide ? 'lg' : 'md'}
        closeLabel={closeLabel ?? t('common.close')}
        className="gap-0 p-0"
        // without a description there is nothing to point at
        {...(description ? {} : { 'aria-describedby': undefined })}
        // for its first moment Radix doesn't count a question over this dialog, and a quick key or tap would close both
        // the calendar in a dialog takes its own Escape
        onEscapeKeyDown={(e) => (asked() || (e.target as Element).closest('[data-calendar]')) && e.preventDefault()}
        onInteractOutside={(e) => asked() && e.preventDefault()}
      >
        <DialogHeader className="border-b border-border px-5 py-4">
          <DialogTitle className="text-lg">{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children && <div className="px-5 py-4">{children}</div>}
        {footer && <DialogFooter className="pb-safe mt-0 border-t border-border px-5 pt-3 sm:pb-3">{footer}</DialogFooter>}
      </DialogContent>
    </UIDialog>
  )
}

/** Asks before something that can't be taken back, or that drops users. */
export function Confirm({
  title,
  children,
  action,
  danger,
  onConfirm,
  onClose,
}: {
  title: string
  children?: ReactNode
  action: string
  danger?: boolean
  /** throws to keep the dialog open with the error */
  onConfirm: () => Promise<unknown> | void
  onClose: () => void
}) {
  const { t } = useLang()
  const [error, setError] = useState<string | null>(null)
  useFocusBack(true)
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      destructive={danger}
      confirmLabel={action}
      cancelLabel={t('common.cancel')}
      onConfirm={async () => {
        setError(null)
        try {
          await onConfirm()
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e))
          throw e
        }
      }}
    >
      {(children || error) && (
        <div className="flex flex-col gap-3 text-sm text-muted-foreground">
          {children}
          {error && <ErrorBox>{error}</ErrorBox>}
        </div>
      )}
    </ConfirmDialog>
  )
}

// --- menus -----------------------------------------------------------------------

export interface MenuItem {
  label: string
  icon?: ReactNode
  danger?: boolean
  /** a second line: what it does, or why it is off */
  hint?: string
  disabled?: boolean
  /** a choice in a list of choices */
  checked?: boolean
  /** a line above this item */
  divide?: boolean
  onSelect: () => void
}

function ItemText({ item }: { item: MenuItem }) {
  return (
    <span className="flex min-w-0 flex-col">
      {item.label}
      {item.hint && <span className="text-xs text-muted-foreground">{item.hint}</span>}
    </span>
  )
}

export function Menu({
  label,
  children,
  items,
  className,
  variant = 'secondary',
  size = 'icon',
}: {
  /** the trigger's accessible name */
  label: string
  children: ReactNode
  items: MenuItem[]
  className?: string
  variant?: Variant
  size?: Size
}) {
  const radio = items.some((i) => i.checked !== undefined)
  const current = items.find((i) => i.checked)?.label ?? ''
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button variant={variant} size={size} aria-label={label} className={className}>
          {children}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" aria-label={label} className="w-62 max-w-[calc(100vw-16px)]">
        {radio ? (
          <DropdownMenuRadioGroup value={current} onValueChange={(v) => items.find((i) => i.label === v)?.onSelect()}>
            {items.map((item) => (
              <div key={item.label}>
                {item.divide && <DropdownMenuSeparator />}
                <DropdownMenuRadioItem value={item.label} disabled={item.disabled} className="items-start max-sm:min-h-11">
                  <ItemText item={item} />
                </DropdownMenuRadioItem>
              </div>
            ))}
          </DropdownMenuRadioGroup>
        ) : (
          items.map((item) => (
            <div key={item.label}>
              {item.divide && <DropdownMenuSeparator />}
              <DropdownMenuItem
                variant={item.danger ? 'destructive' : 'default'}
                disabled={item.disabled}
                onSelect={item.onSelect}
                className="items-start max-sm:min-h-11 [&>svg]:mt-0.5"
              >
                {item.icon}
                <ItemText item={item} />
              </DropdownMenuItem>
            </div>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// --- toasts ------------------------------------------------------------------

type Push = (text: string, tone?: 'ok' | 'error', action?: { label: string; run: () => void }) => void

/** The design system's toasts, at the bottom on the end side; errors stay until closed. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { dir } = useLang()
  const theme = useAppliedTheme()
  return (
    <>
      {children}
      <Toaster theme={theme} dir={dir} visibleToasts={4} />
    </>
  )
}

/**
 * Shows a toast in the page's words: what happened, and an action when it can be undone. The
 * design system's toast() takes no words for its close button, so this hands sonner the
 * design system's own card with the page's.
 */
export function useToast(): Push {
  const { t } = useLang()
  return useMemo<Push>(
    () => (text, tone = 'ok', action) => {
      const error = tone === 'error'
      sonner.custom(
        (id) => (
          <ToastCard
            kind={error ? 'error' : 'success'}
            title={text}
            action={action && { label: action.label, onClick: () => action.run() }}
            closeButton={error ? 'always' : 'none'}
            labels={{ close: t('common.dismiss') }}
            onDismiss={() => sonner.dismiss(id)}
          />
        ),
        { duration: error ? Infinity : 3500 },
      )
    },
    [t],
  )
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // Plain-HTTP pages have no clipboard API; fall back to a hidden textarea.
    const area = document.createElement('textarea')
    area.value = text
    document.body.append(area)
    area.select()
    document.execCommand('copy')
    area.remove()
  }
}

export function CopyButton({
  text,
  label,
  name,
  variant,
  size = 'sm',
  className,
}: {
  text: string
  label?: string
  /** a fuller name for screen readers, when the label alone is ambiguous */
  name?: string
  variant?: Variant
  size?: Size
  className?: string
}) {
  const { t } = useLang()
  const [copied, setCopied] = useState(false)
  return (
    <Button
      size={size}
      variant={variant}
      className={className}
      aria-label={name}
      onClick={async () => {
        await copyText(text)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}
    >
      {copied ? <Check className="text-success-text" /> : <Copy />}
      {copied ? t('common.copied') : (label ?? t('common.copy'))}
      <span className="sr-only" aria-live="polite">
        {copied ? t('common.copied') : ''}
      </span>
    </Button>
  )
}

/** The QR code, drawn with the same library that makes the PNG to download (lib/qr.ts), so the two always match. */
export function QrCode({ text, label, size = 200 }: { text: string; /** what the code holds, for screen readers */ label: string; size?: number }) {
  const svg = useMemo(() => {
    const qr = qrcode(0, 'M')
    qr.addData(text)
    qr.make()
    // The wrapper is the labelled image; hide the inner <svg> from screen readers.
    return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true }).replace('<svg ', '<svg aria-hidden="true" ')
  }, [text])
  return (
    <div
      className="rounded-md bg-white p-1 [&>svg]:h-full [&>svg]:w-full"
      style={{ width: size, height: size }}
      role="img"
      aria-label={label}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}

const NOTICE = { info: 'neutral', warn: 'warning', danger: 'destructive' } as const

/** A note in the flow of the page. Not announced: it is there from the start. */
export function Notice({ tone = 'info', children, className }: { tone?: keyof typeof NOTICE; children: ReactNode; className?: string }) {
  const Icon = tone === 'info' ? Info : TriangleAlert
  return (
    <Alert role={undefined} variant={NOTICE[tone]} className={cn('px-3 text-sm', tone === 'info' && 'bg-surface-alt', className)}>
      <Icon />
      <div className="col-start-2 min-w-0 break-words">{children}</div>
    </Alert>
  )
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return (
    // the text often comes from the server in English, so each box reads in its own direction
    <Alert variant="destructive" dir="auto" className="block whitespace-pre-wrap break-words px-3 py-2 text-sm text-destructive-text">
      {children}
    </Alert>
  )
}

// --- choices -------------------------------------------------------------------

/** A tick box; the label around it names it. */
export function Checkbox({
  checked,
  onChange,
  disabled,
  className,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  className?: string
}) {
  return <UICheckbox checked={checked} disabled={disabled} onCheckedChange={(c) => onChange(c === true)} className={className} />
}

/** One of two or three options, side by side, as a radio group: arrow keys move the choice. */
export function Choice<T extends string>({
  value,
  options,
  onChange,
  label,
  labelledBy,
  className,
}: {
  value: T
  options: [T, string][]
  onChange: (v: T) => void
  label?: string
  labelledBy?: string
  className?: string
}) {
  return (
    <ToggleGroup
      type="single"
      role="radiogroup"
      aria-label={label}
      aria-labelledby={labelledBy}
      value={value}
      // pressing the chosen one again keeps it: one is always chosen
      onValueChange={(v) => v && onChange(v as T)}
      className={cn('flex w-full', className)}
    >
      {options.map(([v, text]) => (
        <ToggleGroupItem key={v} value={v} onFocus={() => v !== value && onChange(v)} className="h-8 min-w-0 flex-1 px-2 text-sm max-sm:h-10">
          {text}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

/** A section that opens and closes, closed at first. */
export function Disclosure({
  title,
  hint,
  children,
  className,
  defaultOpen = false,
}: {
  title: string
  hint?: string
  children: ReactNode
  className?: string
  defaultOpen?: boolean
}) {
  return (
    <UIDisclosure
      defaultOpen={defaultOpen}
      className={className}
      title={
        // with the padding around it, 44 px on phones
        <span className="flex flex-col justify-center max-sm:min-h-6">
          <span className="font-semibold">{title}</span>
          {hint && <span className="text-sm font-normal text-muted-foreground">{hint}</span>}
        </span>
      }
    >
      {children}
    </UIDisclosure>
  )
}

/** Whether the window is at least Tailwind's md wide, where vertical tabs stand in a column. */
function useWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches)
  useEffect(() => {
    const media = window.matchMedia(WIDE)
    const onChange = () => setWide(media.matches)
    onChange()
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  return wide
}
const WIDE = '(min-width: 768px)'

/** The page's tabs, with arrow keys that move between them. The panel below is the caller's. */
export function Tabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
  idBase,
  tight = false,
  vertical = false,
  children,
}: {
  label: string
  /** each tab: its value, its name and, if it has one, its icon */
  tabs: [T, string, ReactNode?][]
  value: T
  onChange: (t: T) => void
  idBase: string
  /** narrower padding below 400 px, so four tabs fit a 320 px phone without scrolling */
  tight?: boolean
  /** a column on the left from md up, as nasnet-ui's vertical tabs; a row above on phones */
  vertical?: boolean
  /** the panel, beside the column when vertical */
  children?: ReactNode
}) {
  // up and down move in a column, left and right in the row it is on a phone
  const column = useWide() && vertical
  return (
    <UITabs value={value} onValueChange={(v) => onChange(v as T)} orientation={column ? 'vertical' : 'horizontal'}>
      <div className={cn('flex flex-col gap-3', vertical && 'md:sticky md:top-20 md:w-55 md:shrink-0')}>
      <TabsList aria-label={label} className={cn(tight ? 'gap-0.5 min-[400px]:gap-1' : 'gap-1')}>
        {tabs.map(([t, text, icon]) => (
          <TabsTrigger
            key={t}
            value={t}
            id={`${idBase}-${t}`}
            aria-controls={`${idBase}-panel`}
            // no icons on a phone: with them the last of four tabs is off the screen
            className={cn('max-sm:h-11 max-sm:[&>svg]:hidden', tight && 'px-1 min-[400px]:px-3')}
            // Radix focuses the tab from code on mousedown, which browsers mark as keyboard focus and ring;
            // focusing it first without the ring keeps the ring for the keyboard only
            onMouseDown={(e) => e.button === 0 && (e.currentTarget as HTMLElement).focus({ focusVisible: false } as FocusOptions)}
          >
            {icon}
            {text}
          </TabsTrigger>
        ))}
      </TabsList>
      </div>
      {children && <div className="min-w-0 flex-1">{children}</div>}
    </UITabs>
  )
}
