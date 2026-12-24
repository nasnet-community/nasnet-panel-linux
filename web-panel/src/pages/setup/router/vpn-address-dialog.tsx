import { useId, useState, type FormEvent } from "react"
import { Button } from "@nasnet-community/ui"
import { Reveal, Swap } from "@/components/motion"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type { Verdict } from "@/lib/types/network"
import type { DomainCheck } from "@/lib/types/setup"
import { DomainRecord } from "../server/domain-record"
import { useDomain } from "../server/use-address"
import { CheckRow, Choices, ErrorText, TextButton } from "./parts"
import { VerdictLines } from "./verdict-lines"
import { WithIP } from "./vpn-server-public"
import { useWords } from "./words"

/** The router asks from its own side of the VPN, so what "here" is has to be said by the check of the home line. */
function leadsTo(check: DomainCheck | undefined, ip: string): DomainCheck | null {
    if (!check) return null
    const here = check.addresses.length > 0 && check.addresses.every((a) => a === ip)
    const state = here ? "here" : check.state === "here" ? "elsewhere" : check.state
    return { ...check, state, record: { ...check.record, type: "A", value: ip } }
}

/** What is written into every code: the public IP or an own domain. */
export function VPNAddressDialog({ host, ip, busy, verdicts, error, onClose, onSave }: {
    host: string; ip: string; busy: boolean; verdicts: Verdict[]; error?: string; onClose: () => void; onSave: (host: string) => void
}) {
    const { t } = useWords()
    const id = useId()
    const [kind, setKind] = useState<"ip" | "domain">(host ? "domain" : "ip")
    const [text, setText] = useState(host)
    const domain = useDomain(text, kind === "domain")
    const check = leadsTo(domain.result, ip)

    const { state } = domain
    const looking = state === "typing" || state === "checking"
    const led = check && (state === "here" || state === "elsewhere" || state === "proxied" || state === "not_found") ? check : null
    // Without a known address nobody can say where it should lead, so it's left to the reader.
    const unsure = !!led && !ip && led.addresses.length > 0
    const wrong = !!led && !unsure && led.state !== "here"
    const ready = kind === "ip" || led?.state === "here" || unsure || state === "failed"

    const save = (e: FormEvent) => {
        e.preventDefault()
        // A dialog's form is inside the wizard's own.
        e.stopPropagation()
        if (ready && !busy) onSave(kind === "ip" ? "" : domain.domain)
    }
    const again = <TextButton onClick={domain.again}>{t("wan.checkAgain")}</TextButton>
    const addresses = led?.addresses.join(", ") ?? ""
    const own = (
        <Reveal open={kind === "domain"} className="flex flex-col gap-3 px-4 pb-4 sm:ps-12">
            <div>
                <label htmlFor={`${id}-domain`} className="mb-2 block text-sm font-medium">{t("vpnServer.host.domain")}</label>
                <Input
                    id={`${id}-domain`} dir="ltr" inputMode="url" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} className="h-11 font-mono text-sm"
                    value={text} onChange={(e) => setText(e.target.value)} aria-invalid={wrong || state === "invalid" || undefined} aria-describedby={`${id}-answer`}
                />
            </div>
            <div id={`${id}-answer`} aria-live="polite">
                <Swap as="div" fit on={`${looking} ${state} ${led?.state}`}>
                    {state === "empty" ? null : state === "invalid" ? <ErrorText>{t("vpnServer.host.invalid")}</ErrorText> : (
                        <ul>
                            {looking ? <CheckRow state="busy" title={t("vpnServer.host.looking")} />
                                : state === "failed" ? <CheckRow state="warn" title={t("vpnServer.host.failed")} text={t("vpnServer.host.failedText")} end={again} />
                                : unsure ? <CheckRow state="warn" title={t("vpnServer.host.leads", { address: addresses })} text={t("vpnServer.host.unsure")} end={again} />
                                : led?.state === "here" ? <CheckRow state="ok" title={t("vpnServer.host.leads", { address: ip })} text={t("vpnServer.host.now")} end={again} />
                                : <CheckRow
                                      state="bad" title={t(led?.state === "not_found" ? "vpnServer.host.notFound" : led?.state === "proxied" ? "vpnServer.host.proxied" : "vpnServer.host.elsewhere", { address: addresses })}
                                      text={t(led?.state === "proxied" ? "vpnServer.host.proxiedText" : "vpnServer.host.record")} end={again}
                                  />}
                        </ul>
                    )}
                </Swap>
            </div>
            <Reveal open={wrong && !looking}>{led ? <DomainRecord check={led} ip={ip} /> : null}</Reveal>
        </Reveal>
    )
    return (
        <Dialog open onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-[560px] overflow-y-auto">
                <form onSubmit={save} noValidate className="flex flex-col gap-5">
                    <DialogHeader className="border-b-0 pe-8 pb-0 text-start">
                        <DialogTitle className="leading-6">{t("vpnServer.host.title")}</DialogTitle>
                        <DialogDescription className="text-text-secondary">{t("vpnServer.host.text")}</DialogDescription>
                    </DialogHeader>
                    <Choices
                        label={t("vpnServer.host.label")} value={kind} onChange={setKind}
                        options={[
                            { value: "ip", title: t("vpnServer.public.title"), text: ip ? <WithIP say="host.ip" ip={ip} /> : t("vpnServer.host.ipLater") },
                            { value: "domain", title: t("vpnServer.host.own"), text: t("vpnServer.host.ownText"), more: own },
                        ]}
                    />
                    <div aria-live="polite" className="contents">
                        <VerdictLines verdicts={verdicts} />
                        <Reveal open={!!error}><ErrorText>{error}</ErrorText></Reveal>
                    </div>
                    <DialogFooter className="border-t border-border pt-4 max-sm:gap-2">
                        <Button type="button" variant="outline" className="max-md:h-11" onClick={onClose}>{t("cancel")}</Button>
                        <Button type="submit" className="max-md:h-11" disabled={!ready} loading={busy}>{t(kind === "ip" ? "vpnServer.host.useIp" : "vpnServer.host.useDomain")}</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
