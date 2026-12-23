import { useTranslation } from "react-i18next"
import { useMoment } from "@/components/motion"
import { toast } from "@/lib/toast"
import { copyToClipboard } from "@/lib/utils"

/** Copies and says so, or says that it didn't work. The first is true for a moment after it did. */
export function useCopy() {
    const { t } = useTranslation("setupServer")
    const [copied, showCopied] = useMoment()
    const copy = async (text: string, said = t("copied")) => {
        if (!(await copyToClipboard(text))) return void toast.error(t("copyFailed"))
        showCopied()
        toast.success(said)
    }
    return [copied, copy] as const
}
