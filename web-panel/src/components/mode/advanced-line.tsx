import { Link } from "react-router"
import { SlidersHorizontal } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Button } from "@nasnet-community/ui"
import { useModeSwitch } from "./mode-switch"

/** The slim line on an Advanced page that was opened in Easy. */
export function AdvancedLine({ page }: { page: string }) {
    const { t } = useTranslation("layout")
    const { busy, choose } = useModeSwitch()
    return (
        <div role="note" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-card py-2 ps-4 pe-2 text-sm">
            <span className="flex min-w-0 flex-1 basis-60 items-center gap-3">
                <SlidersHorizontal className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span>
                    <strong className="me-3 font-semibold">{page}</strong>
                    <span className="text-text-secondary">{t("mode.line.text")}</span>
                </span>
            </span>
            <span className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Link to="/dashboard" className="inline-flex items-center rounded-sm font-medium underline decoration-border-strong underline-offset-4 hover:decoration-foreground max-md:min-h-11">
                    {t("mode.line.back")}
                </Link>
                <Button size="sm" className="max-md:h-11" onClick={() => void choose("advanced")} loading={busy}>
                    {t("mode.line.switch")}
                </Button>
            </span>
        </div>
    )
}
