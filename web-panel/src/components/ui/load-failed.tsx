import { useEffect, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { Spinner } from "@nasnet-community/ui"
import { RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { recoverPage, reloadPage, type LoadState } from "@/lib/page-load"

/** In place of a page whose code didn't load. It reloads by itself where that loses nothing. */
export function LoadFailed() {
    const { t } = useTranslation("common")
    const client = useQueryClient()
    const [state, setState] = useState<LoadState>("wait")
    useEffect(() => recoverPage(setState, () => client.isMutating() > 0), [client])

    return (
        <div role="status" className="flex min-h-64 flex-col items-center justify-center gap-4 p-6 text-center">
            {state === "wait" || state === "away" ? <Spinner /> : <RotateCw aria-hidden className="size-6 text-muted-foreground" />}
            <div className="space-y-1">
                <p className="font-semibold">{t(`load.${state}.title`)}</p>
                <p className="max-w-md text-sm text-muted-foreground">{t(`load.${state}.text`)}</p>
            </div>
            {state !== "wait" && <Button onClick={() => void reloadPage()}>{t("load.reload")}</Button>}
        </div>
    )
}
