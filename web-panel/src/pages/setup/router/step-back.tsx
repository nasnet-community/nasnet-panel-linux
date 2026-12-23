import { CircleAlert, TriangleAlert } from "lucide-react"
import { Alert, AlertDescription, AlertTitle, Button } from "@nasnet-community/ui"
import { useIsMobile } from "@/hooks/use-is-mobile"
import { panelSays } from "@/lib/panel-says"
import { notAllBack, useUndoSetup } from "@/lib/queries/use-setup"
import { toast } from "@/lib/toast"
import type { AfterProps } from "./after-props"
import { Fact, TextButton } from "./parts"
import { Screen } from "./shell"
import { useWords } from "./words"

/** The setup never began, was undone, or is still being undone. */
export function StepBack({ run, model: m, answers, applying, refused, onChange, onRetry, onLater, leaving }: AfterProps & {
    /** Why the last try was turned down. */
    refused: string
    onChange: () => void; onRetry: () => void; onLater: () => void; leaving: boolean
}) {
    const { t, vpnName, names } = useWords()
    const phone = useIsMobile()
    const name = m.wifi?.ssid
    const wired = !phone && m.home.ports.some((p) => p.you)
    const undo = useUndoSetup()
    const half = notAllBack(run)
    // Without a reason it never got as far as changing anything.
    const reason = half ? "half" : run.undo_reason || "failed"
    const step = run.error?.step
    const stepName = step === "domestic" || step === "starlink" ? (m.line(step)?.name ?? names[step])
        : step === "vpn" ? vpnName(answers) : step === "wifi" ? t("review.wifi") : step === "home" ? t("undone.home") : ""

    const cause = () => {
        // On a cable, and the address stayed: then nobody was looking, and the text above says so.
        if (reason === "by_hand" || (reason === "not_opened" && wired && !run.address_changes)) return null
        if (reason === "not_opened") {
            return { title: t("undone.likely"), text: wired ? t("undone.oldAddress") : name ? t(phone ? "undone.notJoinedPhone" : "undone.notJoined", { name }) : t("undone.notPlugged") }
        }
        return { title: stepName ? t("undone.stepFailed", { name: stepName }) : t("undone.what"), text: (run.error?.message && panelSays(run.error.message)) || t(half ? "undone.keepsTrying" : "undone.unknown") }
    }
    const undoAgain = () => undo.mutate(undefined, {
        onSuccess: (now) => void (notAllBack(now) ? toast.error(t("undone.titleHalf")) : toast.success(t("undone.backToast"))),
        onError: (e) => void toast.error(t("undone.notUndone"), { description: panelSays(e.message) }),
    })
    const turnedDown = half ? undo.error && { title: t("undone.notUndone"), text: panelSays(undo.error.message) } : refused && { title: t("review.notApplied"), text: refused }
    const why = cause()
    const address = m.home.address.split("/")[0]

    return (
        <Screen
            id={half ? "back-half" : "back"} title={t(half ? "undone.titleHalf" : reason === "failed" ? "undone.titleFailed" : "undone.title")} lead={t(`undone.lead.${reason}`)}
            view={{ stage: "back", current: m.steps.length - 1 }}
            back={<Button variant="outline" onClick={onChange} disabled={applying}>{t("undone.change")}</Button>}
            next={
                <>
                    <TextButton className="me-2 max-md:me-0 max-md:flex-1 max-md:justify-center" onClick={onLater} disabled={leaving || applying}>{t(answers.again ? "undone.leave" : "undone.later")}</TextButton>
                    {half
                        ? <Button onClick={undoAgain} loading={undo.isPending}>{t("undone.again")}</Button>
                        : <Button onClick={onRetry} loading={applying}>{t("tryAgain")}</Button>}
                </>
            }
        >
            {turnedDown && <Alert variant="destructive"><CircleAlert /><AlertTitle>{turnedDown.title}</AlertTitle><AlertDescription>{turnedDown.text}</AlertDescription></Alert>}
            {why && <Alert variant="warning"><TriangleAlert /><AlertTitle>{why.title}</AlertTitle><AlertDescription>{why.text}</AlertDescription></Alert>}
            {reason !== "failed" && !half && <div>
                <h2 className="font-semibold">{t("undone.undone")}</h2>
                <dl className="mt-1">
                    {answers.again ? (
                        <Fact narrow label={t("undone.everything")}>{t("undone.asBefore")}</Fact>
                    ) : (
                        <>
                            <Fact narrow label={t("undone.home")}><span dir="ltr">{address}</span> {t("undone.homeOff")}</Fact>
                            {name && <Fact narrow label={t("review.wifi")}>{t("undone.wifiOff", { name })}</Fact>}
                            <Fact narrow label="VPN">{t("undone.vpnOff", { name: vpnName(answers) })}</Fact>
                            <Fact narrow label={t("review.lines")}>{t("undone.linesBack")}</Fact>
                        </>
                    )}
                </dl>
            </div>}
        </Screen>
    )
}
