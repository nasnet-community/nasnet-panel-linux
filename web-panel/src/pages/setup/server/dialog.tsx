import { useState, type ReactNode, type SyntheticEvent } from "react"
import { useTranslation } from "react-i18next"
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, cn } from "@nasnet-community/ui"

interface ChangeDialogProps {
    title: string
    desc?: string
    save: string
    onSave: () => void
    onClose: () => void
    busy?: boolean
    disabled?: boolean
    /** Saving takes something away for good. */
    danger?: boolean
    /** When closing doesn't cancel anything. */
    closeText?: string
    /** Left of the buttons. */
    extra?: ReactNode
    className?: string
    children: ReactNode
}

/** A dialog that changes one answer. On phones it comes up from the bottom. */
export function ChangeDialog({ title, desc, save, onSave, onClose, busy, disabled, danger, closeText, extra, className, children }: ChangeDialogProps) {
    const { t } = useTranslation("setupServer")
    const [from] = useState(() => document.activeElement)
    const submit = (e: SyntheticEvent) => {
        e.preventDefault()
        // React sends a dialog's submit on to the form it was opened from.
        e.stopPropagation()
        onSave()
    }
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent
                closeLabel={t("dialogClose")}
                // No trigger tells Radix where the focus came from, so it would be lost.
                onCloseAutoFocus={() => {
                    if (from instanceof HTMLElement && document.activeElement === document.body) from.focus()
                }}
                {...(desc ? {} : { "aria-describedby": undefined })}
                className={cn("max-w-[560px] gap-5 max-md:top-auto max-md:bottom-0 max-md:pb-[calc(1.5rem+env(safe-area-inset-bottom))] max-md:w-full max-md:max-w-none max-md:translate-y-0 max-md:rounded-b-none max-md:border-b-0", className)}
            >
                <form noValidate onSubmit={submit} className="contents">
                    <div>
                        <DialogTitle className="pe-8 text-lg leading-6">{title}</DialogTitle>
                        {desc ? <DialogDescription className="mt-1 text-pretty text-text-secondary">{desc}</DialogDescription> : null}
                    </div>
                    {children}
                    <DialogFooter className="mt-0 max-md:[&_button]:h-11 sm:items-center">
                        {extra ? <div className="sm:me-auto">{extra}</div> : null}
                        <Button variant="outline" onClick={onClose}>{closeText ?? t("cancel")}</Button>
                        <Button type="submit" variant={danger ? "destructive" : "default"} loading={busy} disabled={disabled}>{save}</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
