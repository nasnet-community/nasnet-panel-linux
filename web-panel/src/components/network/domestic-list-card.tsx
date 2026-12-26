import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Plus } from "lucide-react"
import { Late, Rows } from "@/components/motion"
import { Section, Field, TextAction } from "@/components/router/parts"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { ltr } from "@/lib/net-format"
import { panelSays } from "@/lib/panel-says"
import { useDeleteDomesticAddress, useDomesticList, useSaveDomesticAddress, useUpdateDomesticList } from "@/lib/queries/use-domestic-list"
import { toast } from "@/lib/toast"
import type { DomesticAddress } from "@/lib/types/network"

const said = (error: unknown) => (error instanceof Error ? panelSays(error.message) : undefined)

/** The list behind "domestic", and the addresses added to it by hand. */
export function DomesticListCard() {
    const { t } = useTranslation("router")
    const list = useDomesticList()
    const update = useUpdateDomesticList()
    const [open, setOpen] = useState<DomesticAddress | "new" | null>(null)

    const refresh = () => update.mutate(undefined, {
        onSuccess: () => toast.success(t("domesticList.updated")),
        onError: (e) => toast.error(t("domesticList.notUpdated"), { description: said(e) }),
    })
    const view = list.data
    return (
        <Section
            title={t("domesticList.title")}
            lead={t("domesticList.lead")}
            action={
                <div className="flex gap-2 max-md:mb-1.5">
                    <Button size="sm" variant="outline" className="max-md:h-11" loading={update.isPending} onClick={refresh}>{t("domesticList.update")}</Button>
                    <Button size="sm" className="max-md:h-11" disabled={!view} onClick={() => setOpen("new")}><Plus aria-hidden />{t("forwards.add")}</Button>
                </div>
            }
        >
            {list.isLoading && <Late><Skeleton className="h-24 w-full" /></Late>}
            {list.isError && <p className="text-sm text-warning-text">{t("domesticList.readError")} {said(list.error)}</p>}
            {view && (
                <div className="border-t border-border-subtle">
                    {view.failing && <p className="border-b border-border-subtle py-3 text-sm text-warning-text">{t("domesticList.failing")}</p>}
                    {view.own.length === 0
                        ? <p className="pt-3 text-sm text-text-secondary">{t("domesticList.none")}</p>
                        : (
                            <Rows on={view.own.map((a) => a.id).join()} className="divide-y divide-border-subtle">
                                {view.own.map((a) => (
                                    <li key={a.id} className="flex min-h-14 items-center gap-4 py-2.5">
                                        <div className="min-w-0 flex-1 text-start">
                                            <p className="font-mono text-sm font-medium"><bdi dir="ltr">{a.address}</bdi></p>
                                            {a.note && <p className="text-xs text-text-secondary [overflow-wrap:anywhere]"><bdi>{a.note}</bdi></p>}
                                        </div>
                                        <TextAction aria-label={t("domesticList.changeOf", { address: ltr(a.address) })} onClick={() => setOpen(a)}>{t("domesticList.change")}</TextAction>
                                    </li>
                                ))}
                            </Rows>
                        )}
                </div>
            )}
            {open && <AddressDialog known={open === "new" ? null : open} onClose={() => setOpen(null)} />}
        </Section>
    )
}

function AddressDialog({ known, onClose }: { known: DomesticAddress | null; onClose: () => void }) {
    const { t } = useTranslation("router")
    const save = useSaveDomesticAddress()
    const remove = useDeleteDomesticAddress()
    const confirm = useConfirm()
    const [address, setAddress] = useState(known?.address ?? "")
    const [note, setNote] = useState(known?.note ?? "")
    const [error, setError] = useState<string>()

    const submit = async () => {
        setError(undefined)
        try {
            await save.mutateAsync({ id: known?.id, address: address.trim(), note: note.trim() })
            toast.success(t(known ? "domesticList.saved" : "domesticList.added", { address: ltr(address.trim()) }))
            onClose()
        } catch (e) {
            setError(said(e))
        }
    }
    const del = async () => {
        if (!known) return
        const sure = await confirm({
            title: t("domesticList.removeTitle", { address: ltr(known.address) }),
            description: t("domesticList.removeWhat"),
            confirmLabel: t("forwards.remove"),
            variant: "destructive",
        })
        if (!sure) return
        try {
            await remove.mutateAsync(known.id)
            toast.success(t("domesticList.removed", { address: ltr(known.address) }))
            onClose()
        } catch (e) {
            toast.error(t("domesticList.notRemoved"), { description: said(e) })
        }
    }
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[480px] overflow-y-auto">
                <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); void submit() }}>
                    <DialogHeader className="border-0 pb-0 pe-8 text-start">
                        <DialogTitle className="leading-6">{t(known ? "domesticList.editTitle" : "domesticList.newTitle")}</DialogTitle>
                        <DialogDescription className="text-text-secondary">{t("domesticList.dialogLead")}</DialogDescription>
                    </DialogHeader>
                    <Field label={t("domesticList.address")} hint={t("domesticList.addressHint")} error={error}>
                        {(c) => <Input {...c} dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} className="h-11 font-mono" placeholder="203.0.113.7" value={address} onChange={(e) => { setAddress(e.target.value); setError(undefined) }} />}
                    </Field>
                    <Field label={t("forwards.note")}>
                        {(c) => <Input {...c} dir="auto" autoComplete="off" maxLength={100} className="h-11" value={note} onChange={(e) => setNote(e.target.value)} />}
                    </Field>
                    <div className="flex items-center gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                        {known && <Button type="button" variant="ghost" className="me-auto text-destructive-text" loading={remove.isPending} onClick={() => void del()}>{t("forwards.remove")}</Button>}
                        <Button type="button" variant="outline" className="ms-auto" onClick={onClose}>{t("change.cancel")}</Button>
                        <Button type="submit" disabled={!address.trim()} loading={save.isPending}>{t("line.save")}</Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    )
}
