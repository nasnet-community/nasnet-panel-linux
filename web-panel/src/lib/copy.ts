import i18n from "@/i18n"
import { toast } from "@/lib/toast"
import { copyToClipboard } from "@/lib/utils"

/** Copies and says how it went. A browser may refuse, above all on plain http. */
export async function copyAndSay(text: string, done: string, description?: string): Promise<boolean> {
    const ok = await copyToClipboard(text)
    if (ok) toast.success(done, description ? { description } : undefined)
    else toast.error(i18n.t("common:copy.failed"))
    return ok
}
