import { useEffect, useId, useRef, useState } from "react"
import { Trans } from "react-i18next"
import { Check, Upload } from "lucide-react"
import { Button, Spinner, Textarea } from "@nasnet-community/ui"
import { Reveal, Swap } from "@/components/motion"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useVpnText } from "@/components/network/use-vpn-text"
import { toast } from "@/lib/toast"
import type { Verdict } from "@/lib/types/network"
import type { VPNSource } from "@/lib/types/setup"
import { detectFormat } from "@/lib/vpn-labels"
import type { Answers } from "./answers"
import { Choices, ErrorText, Mono } from "./parts"
import { VerdictLines } from "./verdict-lines"
import { NASNET, useWords } from "./words"

const TOO_BIG = 64 * 1024

export interface VpnChoice {
    vpn: Answers["vpn"]
    text: string
}

/** NasNet VPN, or a WireGuard config or link in one box. */
export function VpnDialog({ value, text, start, busy, verdicts, error, onClose, onSave }: {
    value: Answers["vpn"]; text: string; start?: VPNSource; busy: boolean; verdicts: Verdict[]; error?: string
    onClose: () => void; onSave: (choice: VpnChoice) => void
}) {
    const { t } = useWords()
    const id = useId()
    const [source, setSource] = useState<VPNSource>(start ?? value.source)
    const [name, setName] = useState(value.name)
    const [fromLink, setFromLink] = useState(false)
    const picker = useRef<HTMLInputElement>(null)
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
    const vpn = useVpnText({
        onRead: (config) => {
            if (!config.suggested_name) return
            setName(config.suggested_name)
            setFromLink(true)
        },
    })

    // What was pasted before comes back when this opens again.
    const first = useRef(vpn)
    useEffect(() => {
        if (text) {
            first.current.setRaw(text)
            void first.current.check(text)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
    }, [])
    useEffect(() => () => clearTimeout(timer.current), [])

    const own = source === "own"
    const typed = vpn.raw.trim() !== ""
    const keeps = own && !typed && value.known
    const server = vpn.config?.peer?.endpoint.replace(/:\d+$/, "").replace(/^\[|\]$/g, "") ?? ""
    const refused = vpn.verdicts.some((v) => v.level === "reject")
    const ready = !own || keeps || (!!vpn.config && !refused && !vpn.reading)
    const shownName = own ? name.trim() || t("vpn.ownName") : NASNET
    const link = detectFormat(vpn.raw) === "uri"

    const type = (next: string) => {
        vpn.setRaw(next)
        vpn.forget()
        clearTimeout(timer.current)
        // Read once the typing stops, so half a key doesn't flash an error.
        timer.current = setTimeout(() => void vpn.check(next), 500)
    }
    const upload = async (file: File | undefined) => {
        if (!file) return
        if (file.size > TOO_BIG) toast.error(t("vpn.tooBig"))
        else await vpn.readFile(file)
    }
    const save = () => {
        if (!ready || busy) return
        onSave(own
            ? { vpn: { source, name: shownName, server: server || value.server, known: keeps }, text: vpn.raw.trim() }
            : { vpn: { ...value, source: "nasnet" }, text: "" })
    }

    return (
        <Dialog open onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-[560px] gap-5 overflow-y-auto" aria-describedby={undefined}>
                <DialogHeader className="border-b-0 pe-8 pb-0 text-start">
                    <DialogTitle className="leading-6">{t("vpn.title")}</DialogTitle>
                </DialogHeader>
                <Choices
                    label={t("vpn.title")} value={source} onChange={setSource}
                    options={[
                        { value: "nasnet", title: NASNET, text: t("vpn.nasnetText") },
                        { value: "own", title: t("vpn.own"), text: t("vpn.ownText") },
                    ]}
                />
                <Reveal open={own} className="flex flex-col gap-5">
                        <div>
                            <div className="mb-2 flex items-center justify-between gap-3">
                                <label htmlFor={`${id}-text`} className="text-sm font-medium">
                                    <Trans ns="setupRouter" i18nKey="vpn.paste" components={{ m: <Mono /> }} />
                                </label>
                                <Button variant="outline" size="sm" className="max-md:h-11" onClick={() => picker.current?.click()}><Upload />{t("vpn.upload")}</Button>
                                <input
                                    ref={picker} type="file" accept=".conf,.txt,text/plain" className="hidden" aria-hidden tabIndex={-1}
                                    onChange={(e) => {
                                        void upload(e.target.files?.[0])
                                        e.target.value = ""
                                    }}
                                />
                            </div>
                            <Textarea
                                id={`${id}-text`} dir="ltr" spellCheck={false} autoComplete="off" autoCapitalize="none" value={vpn.raw} onChange={(e) => type(e.target.value)}
                                className={link ? "h-[78px] min-h-0 resize-none font-mono text-xs leading-[1.125rem] break-all" : "h-[172px] min-h-0 resize-none font-mono text-xs leading-[1.125rem]"}
                                aria-invalid={!!vpn.error || refused || undefined} aria-describedby={`${id}-read`}
                            />
                            <div id={`${id}-read`} aria-live="polite" className="mt-2 text-sm">
                                <Swap as="div" fit on={vpn.reading ? "reading" : vpn.error ? "error" : !!vpn.config} drawn={!!vpn.config}>
                                {vpn.reading ? (
                                    <p className="flex items-center gap-1.5 text-text-secondary"><Spinner size="sm" className="size-3.5" />{t("vpn.reading")}</p>
                                ) : vpn.error ? (
                                    <ErrorText>{vpn.error}</ErrorText>
                                ) : vpn.config ? (
                                    <p className="flex items-center gap-1.5 text-success-text">
                                        <Check className="size-3.5" strokeWidth={2.5} aria-hidden />
                                        <span>{t(link ? "vpn.linkRead" : "vpn.configRead")} <Mono>{server}</Mono></span>
                                    </p>
                                ) : (
                                    <p className="text-text-secondary">{value.known ? t("vpn.keep") : t("vpn.either")}</p>
                                )}
                                </Swap>
                                <VerdictLines verdicts={vpn.verdicts} />
                            </div>
                        </div>
                        <div>
                            <label htmlFor={`${id}-name`} className="mb-2 block text-sm font-medium">{t("vpn.name")}</label>
                            <Input
                                id={`${id}-name`} className="max-md:h-11" value={name} maxLength={64} placeholder={t("vpn.ownName")} autoComplete="off"
                                aria-describedby={fromLink && link ? `${id}-name-help` : undefined}
                                onChange={(e) => { setName(e.target.value); setFromLink(false) }}
                            />
                            <Reveal open={fromLink && link}><p id={`${id}-name-help`} className="pt-1.5 text-sm leading-[1.125rem] text-text-secondary">{t("vpn.fromLink")}</p></Reveal>
                        </div>
                </Reveal>
                <div aria-live="polite" className="contents">
                    <VerdictLines verdicts={verdicts} />
                    <Reveal open={!!error}><ErrorText>{error}</ErrorText></Reveal>
                </div>
                <DialogFooter className="border-t border-border pt-4 max-sm:gap-2">
                    <Button variant="outline" className="max-md:h-11" onClick={onClose}>{t("cancel")}</Button>
                    <Button className="max-md:h-11" onClick={save} disabled={!ready} loading={busy}><span className="truncate">{t("vpn.use", { name: shownName })}</span></Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
