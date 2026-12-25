import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { endOfDay, type Day } from "@/lib/calendar"
import { verdictsFromError } from "@/lib/api/network"
import { latin } from "@/lib/net-format"
import { useAddHomeVPNPerson } from "@/lib/queries"
import { toast } from "@/lib/toast"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { TextField } from "@/pages/setup/server/parts"
import { DayField, FROM_START, FieldError, NoneButton, TermChips } from "./limit-parts"
import { readLimit } from "./limits"
import { reasonOf, sayFailed } from "./say"
import type { AddedPerson } from "./types"

/** Where a refusal belongs. The rest stands under the name. */
const FIELDS: Record<string, "limit" | "day"> = { limit_bytes: "limit", ends_at: "day" }

/** A name, and a limit and a last day if somebody wants them. The code comes right after. */
export function AddDialog({ onAdded, onClose }: { onAdded: (person: AddedPerson) => void; onClose: () => void }) {
    const { t } = useTranslation("homeVpn")
    const id = useId()
    const add = useAddHomeVPNPerson()
    const [name, setName] = useState("")
    const [gb, setGb] = useState("")
    const [day, setDay] = useState<Day | "">("")
    const [error, setError] = useState<{ name?: string; limit?: string; day?: string }>({})

    const pickDay = (to: Day | "") => { setDay(to); setError({}) }

    const save = async () => {
        if (add.isPending) return
        const typed = name.trim()
        const limit = readLimit(gb)
        if (!typed || limit === undefined) return setError({ name: typed ? undefined : t("add.noName"), limit: limit === undefined ? t("limit.wrong") : undefined })
        const ends = day && endOfDay(day)
        try {
            const person = await add.mutateAsync({ name: typed, ...(limit && { limit_bytes: limit }), ...(ends && { ends_at: ends }) })
            toast.success(t("toast.personAdded", { name: person.name }))
            onAdded(person)
        } catch (refused) {
            setError({ [FIELDS[verdictsFromError(refused)[0]?.field ?? ""] ?? "name"]: reasonOf(refused) })
            sayFailed(refused)
        }
    }

    return (
        <ChangeDialog title={t("people.add")} desc={t("add.sub")} save={t("add.save")} busy={add.isPending} onSave={() => void save()} onClose={onClose} className="md:max-w-[520px]">
            <TextField
                id={`${id}-name`}
                label={t("people.name")}
                help={t("add.help")}
                error={error.name}
                value={name}
                autoFocus
                autoComplete="off"
                dir="auto"
                className={FROM_START}
                maxLength={64}
                onChange={(e) => { setName(e.target.value); setError({}) }}
            />
            <TextField
                id={`${id}-limit`}
                label={t("limit.traffic")}
                help={t("limit.trafficHelp")}
                error={error.limit}
                unit="GB"
                placeholder={t("limit.none")}
                className={FROM_START}
                inputMode="decimal"
                autoComplete="off"
                value={gb}
                onChange={(e) => { setGb(latin(e.target.value)); setError({}) }}
            />
            <div className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-day`} className="text-sm font-medium">{t("limit.end")}</label>
                <div className="flex items-center gap-2">
                    <DayField id={`${id}-day`} label={t("limit.end")} value={day} onChange={pickDay} bad={!!error.day} describedBy={`${id}-day-help`} className="md:h-11" />
                    {day && <NoneButton on={false} label={t("limit.noEnd")} onClick={() => pickDay("")} />}
                </div>
                <TermChips day={day} onPick={pickDay} className="mt-1" />
                {error.day
                    ? <FieldError id={`${id}-day-help`}>{error.day}</FieldError>
                    : <p id={`${id}-day-help`} className="text-sm leading-[1.125rem] text-muted-foreground">{t("limit.endHelp")}</p>}
            </div>
        </ChangeDialog>
    )
}
