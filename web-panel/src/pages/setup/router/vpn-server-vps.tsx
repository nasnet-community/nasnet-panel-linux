import { useId, type ReactNode } from "react"
import { Lock, Server } from "lucide-react"
import { Trans } from "react-i18next"
import { Button } from "@nasnet-community/ui"
import { Reveal } from "@/components/motion"
import { Input } from "@/components/ui/input"
import { panelSays } from "@/lib/panel-says"
import { apart } from "./names"
import { CheckRow, ErrorText, Mono, Note, TextButton } from "./parts"
import type { VPS } from "./use-vps"
import { LoginFields } from "./vps-login"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

/** The VPS as one row, the way the lines look on the WAN page. */
export function VPSRow({ address, more, onChange }: { address: string; more?: ReactNode; onChange: () => void }) {
    const { t } = useWords()
    const name = t("vpnServer.vps.title")
    return (
        <div className="flex flex-wrap items-center gap-3">
            <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-[9px] bg-surface-3 text-text-secondary"><Server className="size-[18px]" /></span>
            <div className="min-w-0 flex-1 basis-24">
                <h2 className="font-semibold">{name}</h2>
                <p className="text-sm leading-[1.125rem] text-text-secondary"><Mono>{address}</Mono>{more}</p>
            </div>
            <TextButton aria-label={t("changeOf", { what: name })} onClick={onChange}>{t("change")}</TextButton>
        </div>
    )
}

function SignIn({ vps }: { vps: VPS }) {
    const { model: m } = useWizard()
    const { t } = useWords()
    const id = useId()
    const { wrong } = vps
    const error = (at: NonNullable<typeof wrong>["at"]) => (wrong?.at === at ? wrong.text : "")
    const field = (which: "address" | "user", value: string, onChange: (text: string) => void) => (
        <div>
            <label htmlFor={`${id}-${which}`} className="mb-2 block text-sm font-medium">{t(`vpnServer.sign.${which}`)}</label>
            <Input
                id={`${id}-${which}`} dir="ltr" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} className="h-11 font-mono text-sm"
                value={value} onChange={(e) => onChange(e.target.value)} readOnly={vps.checking}
                aria-invalid={!!error(which) || undefined} aria-describedby={`${id}-${which}-error`}
            />
        </div>
    )
    return (
        <div
            className="flex flex-col gap-4"
            onKeyDown={(e) => {
                if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement) || e.target.type === "radio") return
                e.preventDefault()
                if (!vps.foreign) void vps.send()
            }}
        >
            <div>
                <div className="grid grid-cols-[minmax(0,1fr)_112px] gap-3 max-md:grid-cols-[minmax(0,1fr)_104px]">
                    {field("address", vps.address, vps.setAddress)}
                    {field("user", vps.user, vps.setUser)}
                </div>
                <div role="alert">
                    {(["address", "user"] as const).map((at) => <Reveal key={at} open={!!error(at)} className="pt-2"><ErrorText id={`${id}-${at}-error`}>{error(at)}</ErrorText></Reveal>)}
                </div>
            </div>
            <LoginFields value={vps.login} onChange={vps.setLogin} error={error("login")} />
            <Reveal open={!!error("vps")} role="alert"><ErrorText>{error("vps")}</ErrorText></Reveal>
            <div><Button type="button" variant="outline" className="max-md:h-11" onClick={() => void vps.send()} disabled={vps.foreign} loading={vps.checking}>{t("vpnServer.sign.check")}</Button></div>
            <Note icon={Lock}>{t("vpnServer.sign.once", { line: m.line("domestic")?.name ?? "" })}</Note>
        </div>
    )
}

export function VPSPart({ vps }: { vps: VPS }) {
    const { answers, model: m } = useWizard()
    const { t } = useWords()
    if (vps.form) return <SignIn vps={vps} />
    const { loginId, vps: v } = answers.vpnServer
    return (
        <div className="flex flex-col gap-3">
            <VPSRow address={v.address} more={v.system ? t("vpnServer.vps.system", { system: v.system }) : null} onChange={vps.change} />
            {loginId ? (
                <ul>
                    <CheckRow state="ok" title={t("vpnServer.vpsCheck.signedIn")} text={<Trans ns="setupRouter" i18nKey="vpnServer.vpsCheck.signedInText" values={{ line: apart(m.line("domestic")?.name ?? ""), user: v.user }} components={{ user: <Mono /> }} />} />
                    <CheckRow state="ok" title={t("vpnServer.vpsCheck.inIran")} />
                    {v.port443By
                        ? <CheckRow state="ok" title={t("vpnServer.vpsCheck.otherPort", { port: v.port })} text={t("vpnServer.vpsCheck.otherPortText", { holder: panelSays(v.port443By) })} />
                        : <CheckRow state="ok" title={t("vpnServer.vpsCheck.free", { port: v.port || 443 })} text={t("vpnServer.vpsCheck.freeText")} />}
                </ul>
            ) : null}
        </div>
    )
}
