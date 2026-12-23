import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { CircleAlert } from "lucide-react"
import { Alert } from "@nasnet-community/ui"
import { Reveal } from "@/components/motion"
import { Checkbox } from "@/components/ui/checkbox"
import { intlLocale } from "@/i18n/format"
import { panelSays } from "@/lib/panel-says"
import { useServerOverview, useSNIs } from "@/lib/queries"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { Fact, Facts, Mono } from "@/pages/setup/server/parts"
import { NoCertificate, nextTry, useWhyNot } from "./certificate"
import { certificateFor, protoNames, type Template } from "./connections"
import type { KeepNote } from "./ports"
import { useAddConnection } from "./use-server"

const SLOW_MS = 30_000

interface TemplateDialogProps {
    nodeId: number
    template: Template
    domain: string
    /** The next free port that wasn't tried. */
    portFor: (tried: number[]) => number | undefined
    keep: KeepNote
    onAdded: () => void
    onClose: () => void
}

/** Says what will be added. Everything is filled in already. */
export function TemplateDialog({ nodeId, template, domain, portFor, keep, onAdded, onClose }: TemplateDialogProps) {
    const { t } = useTranslation("server")
    const whyNot = useWhyNot()
    const gone = useRef(false)
    useEffect(() => {
        gone.current = false
        return () => { gone.current = true }
    }, [])
    const add = useAddConnection(nodeId, keep, gone)
    const { data: overview } = useServerOverview()
    const { data: certificates } = useSNIs()
    const [everyone, setEveryone] = useState(true)
    const [tried, setTried] = useState<number[]>([])
    // Every port of the list was refused: go on with the first one.
    const port = portFor(tried) ?? template.ports[0]
    const name = t(`kind.${template.kind}`)
    const people = overview?.people.total
    const needs = template.needsDomain && !certificateFor(domain, certificates)
    const [until, setUntil] = useState(() => nextTry(domain))
    const waiting = needs && until > 0
    useEffect(() => {
        if (!until) return
        const id = setTimeout(() => setUntil(0), until - Date.now())
        return () => clearTimeout(id)
    }, [until, domain])

    const [busy, setBusy] = useState(false)
    const [slow, setSlow] = useState(false)
    useEffect(() => {
        if (!add.isPending) return
        const id = setTimeout(() => setSlow(true), SLOW_MS)
        return () => clearTimeout(id)
    }, [add.isPending])

    let certificate = t("dialog.certificate")
    if (needs) certificate = t("dialog.certificateFirst")
    if (needs && add.isPending) certificate = t(busy ? "dialog.certificateRunning" : slow ? "dialog.certificateSlow" : "dialog.certificateMaking")
    if (waiting) certificate = t("dialog.certificateWait", { time: new Date(until).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) })

    const save = () => {
        if (add.isPending) return
        // Another tab may have failed in the meantime.
        const next = needs ? nextTry(domain) : 0
        if (next) return setUntil(next)
        setBusy(false)
        setSlow(false)
        add.mutate({ template, port, domain, everyone: everyone && people !== 0, onBusy: () => setBusy(true) }, {
            onSuccess: onAdded,
            onError: (error) => {
                if (error instanceof NoCertificate) setUntil(nextTry(domain))
                // The usual reason is a port that another program holds.
                else if (/port/i.test(error.message)) setTried((old) => [...old, port])
            },
        })
    }

    return (
        <ChangeDialog
            title={t("dialog.title", { name })}
            desc={t("dialog.desc")}
            save={t(tried.length ? "dialog.tryPort" : "dialog.add", { port })}
            busy={add.isPending}
            disabled={waiting}
            onSave={save}
            closeText={add.isPending ? t("dialog.close") : undefined}
            onClose={onClose}
        >
            <Reveal open={add.isError}>
                <Alert variant="destructive" role="alert">
                    <CircleAlert />
                    <span className="[overflow-wrap:anywhere]">
                        <strong className="block">{t(add.error instanceof NoCertificate ? "dialog.noCertificate" : "dialog.failed")}</strong>
                        {(add.error instanceof NoCertificate ? whyNot(add.error, domain) : add.error ? [panelSays(add.error.message)] : []).map((line) => <span key={line} dir="auto" className="block">{line}</span>)}
                    </span>
                </Alert>
            </Reveal>
            <Facts className="-my-3.5">
                <Fact label={t("fact.port")} value={<Mono>{port}</Mono>} detail={protoNames(template.protos, t)} />
                {template.needsDomain ? <Fact label={t("fact.address")} value={<bdi dir="ltr">{domain}</bdi>} detail={<span role="status">{certificate}</span>} /> : null}
            </Facts>
            {people === 0 ? null : (
                <label className="flex cursor-pointer items-start gap-3">
                    <Checkbox className="mt-0.5" checked={everyone} onCheckedChange={(on) => setEveryone(on === true)} disabled={add.isPending} />
                    <span>
                        <span className="block text-base leading-5 font-medium">{t("dialog.everyone")}</span>
                        <span className="text-sm text-text-secondary">{t("dialog.everyoneSub")}</span>
                    </span>
                </label>
            )}
        </ChangeDialog>
    )
}
