import { useTranslation } from "react-i18next"
import type { DomainCheck } from "@/lib/types/setup"
import { RecordTable, Small, type RecordRow } from "./parts"

/** The one record to change where the domain is managed. */
export function DomainRecord({ check, ip }: { check: DomainCheck; ip: string }) {
    const { t } = useTranslation("setupServer")
    const value = check.record.value || ip
    const elsewhere = check.state === "elsewhere"
    const rows: RecordRow[] = [
        { label: t("problem.record"), value: check.record.type },
        { label: t("problem.name"), value: check.record.name, copy: !elsewhere },
        ...(elsewhere ? [{ label: t("problem.now"), value: check.addresses.join(", "), wrong: true }] : []),
        value
            ? { label: t(elsewhere ? "problem.changeTo" : "problem.value"), value, main: true, copy: true }
            : { label: t("problem.value"), value: t("problem.unknownIp"), main: true, plain: true },
    ]
    return (
        <div className="flex flex-col gap-3">
            <RecordTable rows={rows} />
            <Small>{t("problem.note")}</Small>
        </div>
    )
}
