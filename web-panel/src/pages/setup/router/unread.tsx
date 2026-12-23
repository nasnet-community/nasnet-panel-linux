import { useMemo } from "react"
import { useNavigate } from "react-router"
import { Button, Spinner } from "@nasnet-community/ui"
import { NO_ANSWERS, NO_SECRETS } from "./answers"
import { buildModel } from "./model"
import { ErrorText, TextButton } from "./parts"
import { Page, Screen } from "./shell"
import type { Reading } from "./wizard-context"
import { useWords } from "./words"

/** What the router still has to tell, with another try when it didn't. */
export function Unread({ what, reading }: { what: "ports" | "wifi"; reading: Reading }) {
    const { t } = useWords()
    return (
        <span role="status" className="block text-sm font-normal">
            {reading.busy || !reading.failed
                ? <span className="flex items-center gap-2 text-text-secondary"><Spinner size="sm" className="size-3.5" />{t("unread.reading")}</span>
                : <ErrorText>{t(`unread.${what}`)} <TextButton onClick={reading.again}>{t("tryAgain")}</TextButton></ErrorText>}
        </span>
    )
}

/** In place of the whole wizard: without this answer it would start from nothing. */
export function UnreadPage({ what, busy, onRetry }: { what: "run" | "settings"; busy?: boolean; onRetry: () => void }) {
    const { t, names } = useWords()
    const navigate = useNavigate()
    const model = useMemo(() => buildModel(NO_ANSWERS, NO_SECRETS, { detect: null, settled: null, ports: [], radios: [] }, names), [names])
    return (
        <Page model={model} answers={NO_ANSWERS} screen="unread" at={0} celebrate={false} onSkip={() => navigate("/dashboard")} skipLabel={t("close")}>
            <Screen
                id="unread" title={t(`unread.${what}`)} lead={t(`unread.${what}Text`)} view={{ stage: "choose" }}
                next={<Button onClick={onRetry} loading={busy}>{t("tryAgain")}</Button>}
            >
                {null}
            </Screen>
        </Page>
    )
}
