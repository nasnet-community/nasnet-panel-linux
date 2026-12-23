import { useTranslation } from "react-i18next"
import { Button } from "@nasnet-community/ui"
import { useState } from "react"
import { MAX_NAME } from "./answers"
import { Grow, Screen } from "./frame"
import { LimitsDialog } from "./limits"
import { useLimitsText } from "./limits-text"
import { TextButton, TextField } from "./parts"
import type { StepProps } from "./step-props"

export function PersonStep({ answers, update, go }: StepProps) {
    const { t } = useTranslation("setupServer")
    const [limits, setLimits] = useState(false)
    const limitsText = useLimitsText()
    const name = answers.name.trim() || t("myPhone")
    const none = !answers.limitGb && !answers.days
    return (
        <Screen
            title={t("person.title")}
            lead={t("person.lead")}
            onSubmit={() => go("review")}
            foot={
                <>
                    <Button variant="outline" onClick={() => go("address")}>{t("back")}</Button>
                    <Grow />
                    <Button type="submit">{t("next")}</Button>
                </>
            }
            drawing={{
                address: answers.kind === "domain" ? answers.domain : answers.ip,
                internet: { state: "live" },
                people: [{ id: "first", name, detail: t("person.notYet"), state: "idle" }],
                title: t("person.drawing", { name }),
            }}
        >
            <div className="flex flex-col gap-4">
                <TextField
                    id="step-name"
                    label={t("person.name")}
                    help={t("person.help")}
                    placeholder={t("myPhone")}
                    value={answers.name}
                    maxLength={MAX_NAME}
                    autoComplete="off"
                    dir="auto"
                    onChange={(e) => update({ name: e.target.value })}
                />
                <p className="border-t border-border-subtle pt-4 text-sm text-text-secondary">
                    {none ? t("limits.noneDot") : limitsText(answers.limitGb, answers.days)}{" "}
                    <TextButton onClick={() => setLimits(true)} aria-label={t("changeWhat", { what: t("limits.title") })}>{t("change")}</TextButton>
                </p>
            </div>
            {limits ? (
                <LimitsDialog
                    limits={answers}
                    onClose={() => setLimits(false)}
                    onSave={(next) => { update(next); setLimits(false) }}
                />
            ) : null}
        </Screen>
    )
}
