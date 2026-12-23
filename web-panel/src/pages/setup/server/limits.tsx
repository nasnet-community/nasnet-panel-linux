import { useState } from "react"
import { useTranslation } from "react-i18next"
import { ChangeDialog } from "./dialog"
import { MAX_DAYS, MAX_NAME, type Answers } from "./answers"
import { endDate } from "./limits-text"
import { TextField } from "./parts"

type Limits = Pick<Answers, "limitGb" | "days">

const asText = (n: number) => (n ? String(n) : "")

/** The two fields as text, and as numbers once they make sense. */
function useLimits(start: Limits) {
    const [gb, setGb] = useState(asText(start.limitGb))
    const [days, setDays] = useState(asText(start.days))
    const gbNumber = Number(gb.replace(",", "."))
    const daysNumber = Number(days)
    const gbWrong = gb.trim() !== "" && !(gbNumber > 0 && gbNumber <= 1e6)
    const daysWrong = days.trim() !== "" && !(Number.isInteger(daysNumber) && daysNumber >= 1 && daysNumber <= MAX_DAYS)
    return { gb, setGb, days, setDays, gbWrong, daysWrong, value: { limitGb: gbNumber, days: daysNumber } satisfies Limits }
}

function LimitFields({ id, limits }: { id: string; limits: ReturnType<typeof useLimits> }) {
    const { t } = useTranslation("setupServer")
    const { gb, days, gbWrong, daysWrong, value } = limits
    return (
        <>
            <TextField
                id={`${id}-data`}
                label={t("limits.dataLabel")}
                unit={t("limits.dataUnit")}
                help={t("limits.dataHelp")}
                error={gbWrong ? t("limits.dataWrong") : undefined}
                placeholder={t("limits.none")}
                value={gb}
                onChange={(e) => limits.setGb(e.target.value)}
                inputMode="decimal"
                autoComplete="off"
            />
            <TextField
                id={`${id}-days`}
                label={t("limits.daysLabel")}
                unit={t("limits.daysUnit")}
                help={days.trim() && !daysWrong ? t("limits.daysEnds", { date: endDate(value.days) }) : t("limits.daysHelp")}
                error={daysWrong ? t("limits.daysWrong") : undefined}
                placeholder={t("limits.none")}
                value={days}
                onChange={(e) => limits.setDays(e.target.value)}
                inputMode="numeric"
                autoComplete="off"
            />
        </>
    )
}

function focusWrong(id: string, { gbWrong, daysWrong }: ReturnType<typeof useLimits>): boolean {
    if (!gbWrong && !daysWrong) return false
    document.getElementById(`${id}-${gbWrong ? "data" : "days"}`)?.focus()
    return true
}

interface LimitsDialogProps {
    limits: Limits
    onSave: (limits: Limits) => void
    onClose: () => void
}

export function LimitsDialog({ limits: start, onSave, onClose }: LimitsDialogProps) {
    const { t } = useTranslation("setupServer")
    const limits = useLimits(start)
    return (
        <ChangeDialog
            title={t("limits.title")}
            desc={t("limits.desc")}
            save={t("limits.save")}
            onSave={() => { if (!focusWrong("limits", limits)) onSave(limits.value) }}
            onClose={onClose}
        >
            <LimitFields id="limits" limits={limits} />
        </ChangeDialog>
    )
}

interface PersonDialogProps {
    person: Pick<Answers, "name" | "limitGb" | "days">
    title: string
    onSave: (person: Pick<Answers, "name" | "limitGb" | "days">) => void
    onClose: () => void
}

/** The whole person in one dialog, for the review. */
export function PersonDialog({ person, title, onSave, onClose }: PersonDialogProps) {
    const { t } = useTranslation("setupServer")
    const [name, setName] = useState(person.name)
    const limits = useLimits(person)
    return (
        <ChangeDialog
            title={title}
            save={t("person.save")}
            onSave={() => { if (!focusWrong("person", limits)) onSave({ name, ...limits.value }) }}
            onClose={onClose}
        >
            <TextField
                id="person-name"
                label={t("person.name")}
                help={t("person.help")}
                placeholder={t("myPhone")}
                value={name}
                maxLength={MAX_NAME}
                autoComplete="off"
                dir="auto"
                onChange={(e) => setName(e.target.value)}
            />
            <LimitFields id="person" limits={limits} />
        </ChangeDialog>
    )
}
