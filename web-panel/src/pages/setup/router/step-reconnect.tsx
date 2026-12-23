import { useEffect } from "react"
import { useIsMobile } from "@/hooks/use-is-mobile"
import type { AfterProps } from "./after-props"
import { keepUrl } from "./handover"
import { GoesBack, ReconnectSteps } from "./reconnect-steps"
import { Screen } from "./shell"
import { useWords } from "./words"

const PROBE_EVERY = 3000

/** Goes to the new address by itself as soon as this browser can reach it. */
function useFollow({ urls, token }: AfterProps["handover"], leave: (url: string) => void) {
    const list = urls.join(" ")
    useEffect(() => {
        if (!list || !token) return
        const controller = new AbortController()
        const probe = () => {
            for (const url of list.split(" ").filter((u) => !u.startsWith(`${window.location.origin}/`))) {
                // The answer can't be read from here, but getting one is enough.
                fetch(url, { mode: "no-cors", cache: "no-store", credentials: "omit", signal: controller.signal }).then(
                    () => {
                        if (controller.signal.aborted) return
                        controller.abort()
                        leave(keepUrl(url, token))
                    },
                    () => {},
                )
            }
        }
        probe()
        const timer = setInterval(probe, PROBE_EVERY)
        return () => {
            clearInterval(timer)
            controller.abort()
        }
    }, [list, token, leave])
}

const openPage = (url: string) => window.location.assign(url)

/** The router is on a new address, which this page can't see from here. */
export function StepReconnect({ left, open = openPage, ...props }: AfterProps & { left: number; open?: (url: string) => void }) {
    const { model: m, answers, secrets, handover } = props
    const { t } = useWords()
    const phone = useIsMobile()
    useFollow(handover, open)
    return (
        <Screen
            id="reconnect" title={t("reconnect.title")} lead={t(phone ? "reconnect.leadPhone" : "reconnect.lead")}
            view={{ stage: "reconnect", current: phone ? undefined : m.steps.length }}
        >
            <GoesBack left={left} />
            <ReconnectSteps handover={handover} model={m} answers={answers} secrets={secrets} />
        </Screen>
    )
}
