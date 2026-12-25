import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { QrCode } from "lucide-react"
import { latin } from "@/lib/net-format"
import { useSetUpHomeVPN } from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { TextField } from "@/pages/setup/server/parts"
import { problemOf, problemWords, reasonOf, sayFailed } from "./say"
import { portOf } from "./story"

interface PortDialogProps {
    port: number
    /** Somebody has a code already. */
    newCodes?: boolean
    busy?: boolean
    /** What the router had against the last one. */
    error?: string
    onSave: (port: number) => void
    onClose: () => void
}

/** Where people come in. The wizard and the tab both ask with it. */
export function PortDialog({ port, newCodes, busy, error, onSave, onClose }: PortDialogProps) {
    const { t } = useTranslation("homeVpn")
    const id = useId()
    const [text, setText] = useState(String(port))
    const [wrong, setWrong] = useState(false)
    const [asked, setAsked] = useState("")

    const press = () => {
        if (busy) return
        const next = /^\d+$/.test(text) ? Number(text) : 0
        if (next < 1 || next > 65535) return setWrong(true)
        if (next === port) return onClose()
        setAsked(text)
        onSave(next)
    }
    return (
        <ChangeDialog title={t("portPick.title")} desc={t("portPick.sub")} save={t("portPick.save")} busy={busy} onSave={press} onClose={onClose} className="md:max-w-[480px]">
            <TextField
                id={`${id}-port`}
                label={t("portPick.label")}
                error={wrong ? t("portPick.error") : text === asked ? error : undefined}
                value={text}
                mono
                className="max-w-32 rtl:text-end"
                inputMode="numeric"
                autoComplete="off"
                onChange={(e) => { setText(latin(e.target.value.trim())); setWrong(false) }}
            />
            {newCodes && (
                <p className="grid grid-cols-[16px_minmax(0,1fr)] gap-2.5 text-sm text-pretty text-text-secondary">
                    <QrCode aria-hidden className="mt-0.5 size-4 text-muted-foreground" />{t("portPick.newCodes")}
                </p>
            )}
        </ChangeDialog>
    )
}

/** On the tab it moves right away. A port that is taken is refused before anything changes. */
export function MovePort({ view, onClose }: { view: HomeVPNView; onClose: () => void }) {
    const { t } = useTranslation("homeVpn")
    const setUp = useSetUpHomeVPN()
    const [error, setError] = useState<string>()

    const save = async (port: number) => {
        setError(undefined)
        try {
            await setUp.mutateAsync({
                on: true, way: "public_ip", person: view.people[0]?.name ?? "", host: view.own_domain ? view.host : "", port, site: view.site?.name ?? "", vps: null,
            })
        } catch (refused) {
            const problem = problemOf(refused)
            const { title, next } = problemWords(problem)
            setError(problem.code === "port_taken" ? `${title}. ${next}` : reasonOf(refused))
            return sayFailed(refused)
        }
        toast.success(t("toast.goesOn"))
        onClose()
    }
    return <PortDialog port={portOf(view)} newCodes={view.people.length > 0} busy={setUp.isPending} error={error} onSave={(port) => void save(port)} onClose={onClose} />
}
