import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { useSetup } from "@/lib/queries"
import { displayLocale } from "./catalog"
import { PlainRow, RowButton } from "./plain-row"

/** What the wizard set up and when, and the way back into it. */
export function SetupRow() {
    const { t } = useTranslation("settings")
    const { data } = useSetup()
    // An older backend has no wizard to run.
    if (!data) return null
    const open = data.wizard === "not_started" || data.wizard === "in_progress"
    const kind = t(`setup.kind.${data.role === "server" ? "server" : data.setup || "none"}`)
    const date = data.finished_at && new Date(data.finished_at).toLocaleDateString(displayLocale(), { day: "numeric", month: "long" })
    return (
        <PlainRow
            id="setup"
            title={t("setup.title")}
            value={open ? t("setup.unfinished") : date ? t("setup.on", { kind, date }) : kind}
            detail={open ? t("setup.unfinishedDetail") : t("setup.detail")}
            action={<RowButton asChild><Link to="/setup">{open ? t("setup.finish") : t("setup.again")}</Link></RowButton>}
        />
    )
}
