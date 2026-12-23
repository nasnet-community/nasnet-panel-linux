import { Copy, Check } from "lucide-react"
import { Swap, useMoment } from "@/components/motion"
import { cn, copyToClipboard } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { useTranslation } from "react-i18next"

interface CopyableTextProps {
    text: string
    className?: string
    iconSize?: number
    badge?: boolean
}

export function CopyableText({ text, className, iconSize = 12, badge = false }: CopyableTextProps) {
    const { t } = useTranslation("common")
    const [copied, showCopied] = useMoment()

    const handleCopy = async (e: React.MouseEvent) => {
        e.preventDefault()
        e.stopPropagation()

        if (!text) return

        if (!(await copyToClipboard(text))) return void toast.error(t("copy.failed"))
        showCopied()

        toast.success(t("copy.copied"), {
            description: text,
            duration: 2000,
        })
    }

    return (
        <button
            onClick={handleCopy}
            className={cn(
                "group/copy relative flex items-center gap-1.5 rounded-sm transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring",
                badge && "bg-muted/50 hover:bg-muted px-2 py-0.5 rounded-md",
                "hover:text-foreground text-start",
                className
            )}
            title={t("copy.clickToCopy")}
        >
            <span className="truncate">{text}</span>
            <Swap on={copied} drawn={copied} className="shrink-0">
                {copied ? (
                    <Check className="text-success-text" style={{ width: iconSize, height: iconSize }} />
                ) : (
                    <Copy
                        className="text-muted-foreground/30 group-hover/copy:text-muted-foreground/70 transition-colors"
                        style={{ width: iconSize, height: iconSize }}
                    />
                )}
            </Swap>
        </button>
    )
}
