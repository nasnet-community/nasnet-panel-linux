import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Plus } from "lucide-react"
import { Rows } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Field, Section, TextAction } from "@/components/router/parts"
import { panelSays } from "@/lib/panel-says"
import { useDeleteDNSRecord, useSaveDNSRecord } from "@/lib/queries/use-dns"
import { toast } from "@/lib/toast"
import type { DNSRecord } from "@/lib/types/home-dns"

const said = (error: unknown) => (error instanceof Error ? panelSays(error.message) : undefined)

/** Names the home answers itself. */
export function DnsRecordsCard({ records }: { records: DNSRecord[] }) {
    const { t } = useTranslation("dns")
    const save = useSaveDNSRecord()
    const [open, setOpen] = useState<DNSRecord | "new" | null>(null)

    const turn = (rec: DNSRecord, enabled: boolean) => save.mutate({ ...rec, enabled }, {
        onSuccess: () => toast.success(t(enabled ? "records.turnedOn" : "records.turnedOff", { name: rec.name })),
        onError: (e) => toast.error(t("failed"), { description: said(e) }),
    })
    return (
        <Section
            title={t("records.title")}
            lead={t("records.lead")}
            action={<Button size="sm" className="max-md:h-11" onClick={() => setOpen("new")}><Plus aria-hidden />{t("add")}</Button>}
        >
            {records.length === 0
                ? <p className="border-t border-border-subtle pt-4 text-sm text-text-secondary">{t("records.none")}</p>
                : (
                    <Rows on={records.map((r) => r.id).join()} className="divide-y divide-border-subtle border-t border-border-subtle">
                        {records.map((rec) => (
                            <li key={rec.id} className="flex min-h-16 items-center gap-4 py-2.5">
                                <div className="min-w-0 flex-1 text-start">
                                    <p className="font-mono text-sm font-medium [overflow-wrap:anywhere]"><bdi dir="ltr">{rec.name}</bdi></p>
                                    <p className="font-mono text-xs text-text-secondary"><bdi dir="ltr">{rec.address}</bdi></p>
                                </div>
                                <TextAction aria-label={t("records.changeOf", { name: rec.name })} onClick={() => setOpen(rec)}>{t("change")}</TextAction>
                                <Switch checked={rec.enabled} disabled={save.isPending} aria-label={rec.name} onCheckedChange={(on) => turn(rec, on)} />
                            </li>
                        ))}
                    </Rows>
                )}
            {open && <RecordDialog record={open === "new" ? null : open} onClose={() => setOpen(null)} />}
        </Section>
    )
}

function RecordDialog({ record, onClose }: { record: DNSRecord | null; onClose: () => void }) {
    const { t } = useTranslation("dns")
    const save = useSaveDNSRecord()
    const remove = useDeleteDNSRecord()
    const confirm = useConfirm()
    const [name, setName] = useState(record?.name ?? "")
    const [address, setAddress] = useState(record?.address ?? "")
    const [error, setError] = useState("")

    const submit = async () => {
        setError("")
        try {
            await save.mutateAsync({ id: record?.id, name: name.trim(), address: address.trim(), enabled: record?.enabled ?? true })
            toast.success(t(record ? "records.saved" : "records.added", { name: name.trim() }))
            onClose()
        } catch (e) {
            setError(said(e) ?? t("noAnswer"))
        }
    }
    const del = async () => {
        if (!record) return
        const sure = await confirm({
            title: t("records.removeTitle", { name: record.name }),
            description: t("records.removeWhat"),
            confirmLabel: t("records.remove"),
            variant: "destructive",
        })
        if (!sure) return
        try {
            await remove.mutateAsync(record.id)
            toast.success(t("records.removed", { name: record.name }))
            onClose()
        } catch (e) {
            toast.error(t("failed"), { description: said(e) })
        }
    }
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[480px] overflow-y-auto">
                <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); void submit() }}>
                    <DialogHeader className="border-0 pb-0 pe-8 text-start">
                        <DialogTitle className="leading-6">{t(record ? "records.editTitle" : "records.newTitle")}</DialogTitle>
                        <DialogDescription className="text-text-secondary">{t("records.dialogLead")}</DialogDescription>
                    </DialogHeader>
                    <Field label={t("records.name")} hint={t("records.nameHint")}>
                        {(c) => <Input {...c} dir="ltr" autoComplete="off" autoCapitalize="none" spellCheck={false} className="h-11 font-mono" placeholder="nas.home" value={name} onChange={(e) => { setName(e.target.value); setError("") }} />}
                    </Field>
                    <Field label={t("records.address")}>
                        {(c) => <Input {...c} dir="ltr" inputMode="decimal" autoComplete="off" className="h-11 font-mono" placeholder="10.77.0.20" value={address} onChange={(e) => { setAddress(e.target.value); setError("") }} />}
                    </Field>
                    {error && <p role="alert" className="text-sm text-destructive-text">{error}</p>}
                    <div className="flex items-center gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                        {record && <Button type="button" variant="ghost" className="me-auto text-destructive-text" loading={remove.isPending} onClick={() => void del()}>{t("records.remove")}</Button>}
                        <Button type="button" variant="outline" className="ms-auto" onClick={onClose}>{t("cancel")}</Button>
                        <Button type="submit" disabled={!name.trim() || !address.trim()} loading={save.isPending}>{t("save")}</Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    )
}
