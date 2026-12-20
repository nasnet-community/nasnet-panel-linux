import { useEffect, useId, useState } from "react"
import { Loader2 } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import type { Node } from "@/lib/types"

/** Asks for the notice users see, then starts maintenance on one node. */
export function MaintenanceDialog({
    node,
    pending,
    onConfirm,
    onOpenChange,
}: {
    node: Node | null
    pending: boolean
    onConfirm: (message: string) => void
    onOpenChange: (open: boolean) => void
}) {
    const { t } = useTranslation("nodes")
    const id = useId()
    const [message, setMessage] = useState("")
    useEffect(() => { if (node) setMessage(node.maintenance_message ?? "") }, [node])

    return (
        <Dialog open={!!node} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{t("maintenance.title", { name: node?.name })}</DialogTitle>
                    <DialogDescription>
                        {t("maintenance.description")}
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-2">
                    <Label htmlFor={id}>{t("maintenance.message")} <span className="font-normal text-muted-foreground">{t("maintenance.optional")}</span></Label>
                    <Textarea
                        id={id}
                        dir="auto"
                        rows={3}
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        placeholder={t("maintenance.placeholder")}
                    />
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>{t("page.cancel")}</Button>
                    <Button onClick={() => onConfirm(message.trim())} disabled={pending}>
                        {pending && <Loader2 className="size-4 animate-spin" />}
                        {t("maintenance.start")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
