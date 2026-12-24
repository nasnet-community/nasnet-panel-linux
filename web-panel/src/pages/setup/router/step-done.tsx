import { useNavigate } from "react-router"
import { Button } from "@nasnet-community/ui"
import { Rows } from "@/components/motion"
import type { AfterProps } from "./after-props"
import { OwnPassword, PanelAddress, VPNHelp } from "./home-result"
import { Screen } from "./shell"
import { useHomeResult } from "./use-home-result"
import { useWords } from "./words"

export function StepDone(props: AfterProps) {
    const { t } = useWords()
    const navigate = useNavigate()
    const { title, lead, view, vpn, silentLine, sites, home } = useHomeResult(props)
    return (
        <Screen
            id="done" title={title} lead={lead} view={{ stage: "done", ...view }}
            next={<Button onClick={() => navigate("/dashboard")}>{t("done.dashboard")}</Button>}
        >
            <Rows on={String(!!silentLine)}>{silentLine}{sites}{home}</Rows>
            <VPNHelp run={props.run} vpn={vpn} />
            <PanelAddress run={props.run} />
            <OwnPassword />
        </Screen>
    )
}
