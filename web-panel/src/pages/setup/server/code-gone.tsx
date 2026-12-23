import { useTranslation } from "react-i18next"
import { Button } from "@nasnet-community/ui"
import { Grow, Screen } from "./frame"
import type { StepProps } from "./step-props"

/** The setup is done, but the panel no longer holds its code. */
export function CodeGone({ leave }: Pick<StepProps, "leave">) {
    const { t } = useTranslation("setupServer")
    return (
        <Screen
            title={t("scan.gone")}
            lead={t("scan.goneLead")}
            onSubmit={() => leave("/subscriptions")}
            foot={
                <>
                    <Button variant="outline" onClick={() => leave("/dashboard")}>{t("connected.dashboard")}</Button>
                    <Grow />
                    <Button type="submit">{t("scan.goSubscriptions")}</Button>
                </>
            }
            drawing={{}}
        />
    )
}
