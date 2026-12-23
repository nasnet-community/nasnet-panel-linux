import { SatelliteDish } from "lucide-react"
import { Button } from "@nasnet-community/ui"
import type { SetupKind } from "@/lib/types/setup"
import { Choices, Note, TextButton } from "./parts"
import { Screen, WHY_ID } from "./shell"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

const KINDS: SetupKind[] = ["two_lines", "starlink_only", "domestic_only"]

export function StepChoose() {
    const { answers, update, model, detection, next } = useWizard()
    const { t } = useWords()
    const found = detection.settled?.suggestion.setup || null
    const chosen = model.setup

    const note = () => {
        if (detection.looking) return t("choose.looking")
        if (detection.error) {
            return <>{t("choose.failed")} <TextButton onClick={() => detection.check(true)}>{t("wan.checkAgain")}</TextButton></>
        }
        if (answers.again) return t("choose.again")
        if (!found) return t("choose.foundNone")
        return chosen === found ? t(`choose.found.${found}`) : t(`choose.other.${found}`)
    }

    return (
        <Screen
            id="choose" title={t("choose.title")}
            lead={answers.again ? t("choose.leadAgain") : t("choose.lead")}
            why={chosen ? undefined : detection.looking ? t("choose.wait") : t("choose.pickFirst")}
            next={<Button type="submit" disabled={!chosen} aria-describedby={WHY_ID}>{t("next")}</Button>}
            onSubmit={() => {
                if (!chosen) return
                update({ setup: chosen })
                next()
            }}
            view={{ stage: "choose", current: 0 }}
        >
            <Choices
                label={t("choose.label")} value={chosen} onChange={(setup) => update({ setup })}
                options={KINDS.map((value) => ({ value, title: t(`choose.${value}.title`), text: t(`choose.${value}.text`) }))}
            />
            <div role="status"><Note icon={SatelliteDish}>{note()}</Note></div>
        </Screen>
    )
}
