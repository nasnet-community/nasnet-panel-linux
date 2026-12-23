import { useTranslation } from "react-i18next"
import { HiOutlineClipboardCopy, HiOutlineDownload } from "react-icons/hi"
import { ResponsiveDialog } from "@/components/ui/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { copyToClipboard } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { useReverseTunnelPeerConfig } from "@/lib/queries/use-reverse-tunnels"

interface ReverseTunnelPeerDialogProps {
    tunnelId: number | null
    onClose: () => void
}

// Shows what to set up on the end of a tunnel the panel doesn't run.
export function ReverseTunnelPeerDialog({ tunnelId, onClose }: ReverseTunnelPeerDialogProps) {
    const { t } = useTranslation("certificates")
    const { data, isLoading, error } = useReverseTunnelPeerConfig(tunnelId)
    const bridge = data?.kind === "external_bridge"

    return (
        <ResponsiveDialog
            open={tunnelId != null}
            onOpenChange={(open) => !open && onClose()}
            title={bridge ? t("peer.bridgeTitle") : t("peer.portalTitle")}
            description={bridge
                ? t("peer.bridgeDescription")
                : t("peer.portalDescription")}
            onSave={onClose}
            saveLabel={t("peer.done")}
        >
            {isLoading ? (
                <p className="text-sm text-muted-foreground">{t("peer.loading")}</p>
            ) : error ? (
                <p className="text-sm text-destructive">{error instanceof Error ? error.message : t("peer.failed")}</p>
            ) : data ? (
                <div className="space-y-5">
                    {data.config && <CodeBlock label={t("peer.xrayConfig")} text={data.config} file="bridge-config.json" />}
                    {data.link && <CodeBlock label={t("peer.bridgeLink")} text={data.link} />}
                    {data.client && <CodeBlock label={t("peer.clientEntry")} text={data.client} />}
                </div>
            ) : null}
        </ResponsiveDialog>
    )
}

function CodeBlock({ label, text, file }: { label: string; text: string; file?: string }) {
    const { t } = useTranslation("certificates")
    const download = () => {
        const url = URL.createObjectURL(new Blob([text], { type: "application/json" }))
        const a = document.createElement("a")
        a.href = url
        a.download = file!
        a.click()
        URL.revokeObjectURL(url)
    }
    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
                <Label>{label}</Label>
                <div className="flex gap-1">
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                            if (await copyToClipboard(text)) toast.success(t("shared.copied"))
                        }}
                    >
                        <HiOutlineClipboardCopy className="w-4 h-4 me-1.5" />
                        {t("shared.copy")}
                    </Button>
                    {file && (
                        <Button variant="ghost" size="sm" onClick={download}>
                            <HiOutlineDownload className="w-4 h-4 me-1.5" />
                            {t("shared.download")}
                        </Button>
                    )}
                </div>
            </div>
            <pre dir="ltr" className="max-h-72 overflow-auto rounded-md border bg-muted/40 p-3 text-xs font-mono whitespace-pre-wrap break-all">{text}</pre>
        </div>
    )
}
