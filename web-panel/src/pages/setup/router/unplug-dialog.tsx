import { useState } from "react"
import { Button } from "@nasnet-community/ui"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { LineId } from "./answers"
import { CheckRow, Mono, TextButton } from "./parts"
import { PortStrip } from "./port-strip"
import { useNow } from "./use-clock"
import { useWizard } from "./wizard-context"
import { online, useWords } from "./words"

/** Pull a cable out and see which port goes dark. */
export function UnplugDialog({ onClose, onUse }: { onClose: () => void; onUse: (id: LineId, portId: number) => void }) {
    const { model: m, detection: d } = useWizard()
    const { t } = useWords(d.running)
    const now = useNow()
    const line = m.lines.find((l) => l.id === "starlink" && l.via === "cable") ?? m.lines.find((l) => l.via === "cable")!
    // The ports as they were when this opened.
    const [before, setBefore] = useState(() => m.ports)
    const [guess] = useState(line.portId)
    const [darkAt, setDarkAt] = useState<number | null>(null)
    // Once out counts, also after the cable is back.
    const [seen, setSeen] = useState<number[]>([])

    // The browser's own port goes dark while no answer gets through, so the time of the change counts as well.
    const pulled = m.ports.filter((p) => {
        const was = before.find((b) => b.interface_id === p.interface_id)
        return was?.cable && (!p.cable || seen.includes(p.interface_id) || p.cable_changed_at !== was.cable_changed_at)
    })
    const one = pulled.length === 1 ? pulled[0] : null
    if (one && darkAt === null) setDarkAt(now)
    if (pulled.some((p) => !seen.includes(p.interface_id))) setSeen(pulled.map((p) => p.interface_id))
    const startAgain = () => {
        setBefore(m.ports)
        setSeen([])
        setDarkAt(null)
    }

    const name = line.name
    const port = one?.if_name ?? ""
    const seconds = darkAt === null ? 0 : Math.max(0, Math.round((now - darkAt) / 1000))
    const nothing = before.every((p) => !p.cable)
    const title = one ? (one.cable ? t("unplug.titleBack") : t("unplug.titleDark")) : pulled.length > 1 ? t("unplug.titleMany") : t("unplug.title", { name })
    const text = one ? t("unplug.textDark", { port, name }) : pulled.length > 1 ? t("unplug.textMany", { name }) : nothing ? t("unplug.textNone") : t("unplug.text", { name })

    return (
        <Dialog open onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-[560px] gap-5 overflow-y-auto">
                <DialogHeader className="border-b-0 pe-8 pb-0 text-start">
                    <DialogTitle className="leading-6">{title}</DialogTitle>
                    <DialogDescription className="text-text-secondary">{text}</DialogDescription>
                </DialogHeader>
                <PortStrip
                    label={t("unplug.ports")}
                    ports={m.ports.map((p) => {
                        const dark = pulled.includes(p) && !p.cable
                        const theirs = m.lines.find((l) => l.portId === p.interface_id && l !== line)
                        return {
                            id: p.interface_id, marked: dark, works: online(p),
                            plug: !p.cable ? undefined : m.lines.some((l) => l.portId === p.interface_id) || online(p) ? "up" as const : "down" as const,
                            words: (
                                <>
                                    <p className={dark ? "font-semibold" : undefined}><Mono>{p.if_name}</Mono></p>
                                    <p className={dark ? "text-sm font-semibold" : "text-sm text-text-secondary"}>
                                        {dark ? t("unplug.dark") : !p.cable ? t("port.empty") : one === p ? t("unplug.lit") : theirs ? theirs.name : t("port.cable")}
                                    </p>
                                </>
                            ),
                        }
                    })}
                />
                <ul aria-live="polite">
                    {one ? (
                        <>
                            <CheckRow state="ok" title={t("unplug.isOn", { name, port })} text={<><span aria-hidden>{t("unplug.wentDark", { count: seconds })}</span>{" "}{t(guess === one.interface_id ? "unplug.right" : guess === null ? "unplug.known" : "unplug.wrong", { name })}</>} />
                            <CheckRow state={one.cable ? "ok" : "busy"} title={one.cable ? t("unplug.back") : t("unplug.waiting")} text={t(one.cable ? "unplug.backText" : "unplug.waitingText", { port })} />
                        </>
                    ) : pulled.length > 1 ? (
                        <CheckRow state="warn" title={t("unplug.many")} text={<TextButton onClick={startAgain}>{t("unplug.again")}</TextButton>} />
                    ) : (
                        <CheckRow state="busy" title={t("unplug.watching")} text={t("unplug.watchingText")} />
                    )}
                </ul>
                <DialogFooter className="border-t border-border pt-4 max-sm:gap-2">
                    <Button variant="outline" className="max-md:h-11" onClick={onClose}>{t("cancel")}</Button>
                    <Button className="max-md:h-11" disabled={!one} onClick={() => one && onUse(line.id, one.interface_id)}>
                        {one ? t("unplug.use", { port, name }) : t("unplug.useNone")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
