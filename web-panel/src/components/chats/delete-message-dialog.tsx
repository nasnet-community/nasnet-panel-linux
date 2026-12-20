import { useTranslation } from "react-i18next"
import { ResponsiveDialog } from "@/components/ui/responsive-dialog"

interface Props {
    open: boolean
    onOpenChange: (v: boolean) => void
    messageId: number
    onConfirm: (messageId: number) => void
    isPending?: boolean
}

export function DeleteMessageDialog({ open, onOpenChange, messageId, onConfirm, isPending }: Props) {
    const { t } = useTranslation("chats")
    return (
        <ResponsiveDialog
            open={open}
            onOpenChange={onOpenChange}
            title={t("deleteDialog.title")}
            description={t("deleteDialog.description")}
            saveLabel={isPending ? t("deleteDialog.deleting") : t("deleteDialog.delete")}
            saveVariant="destructive"
            saveDisabled={isPending}
            onSave={() => onConfirm(messageId)}
        >
            <div className="text-sm text-muted-foreground">
                {t("deleteDialog.confirm")}
            </div>
        </ResponsiveDialog>
    )
}
