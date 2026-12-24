import { useTranslation } from "react-i18next"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@nasnet-community/ui"
import { Button } from "@/components/ui/button"
import { Command } from "@/pages/setup/server/parts"
import { SHEET } from "./styles"

interface CommandDialogProps {
    title: string
    text: string
    command: string
    onClose: () => void
}

/** A command that cleans a VPS that was silent. */
export function CommandDialog({ title, text, command, onClose }: CommandDialogProps) {
    const { t } = useTranslation("homeVpn")
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent closeLabel={t("close")} className={`max-w-[520px] ${SHEET}`}>
                <div>
                    <DialogTitle className="pe-8 text-lg leading-6">{title}</DialogTitle>
                    <DialogDescription className="mt-1 text-pretty text-text-secondary">{text}</DialogDescription>
                </div>
                <Command>{command}</Command>
                <DialogFooter className="mt-0 max-md:[&_button]:h-11"><Button onClick={onClose}>{t("done")}</Button></DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
