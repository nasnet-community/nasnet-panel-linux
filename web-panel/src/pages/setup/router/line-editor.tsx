import { useEffect, useRef, useState, type ReactNode } from "react"
import { Building, Pencil, SatelliteDish } from "lucide-react"
import { cn } from "@nasnet-community/ui"
import { Reveal, Swap } from "@/components/motion"
import { Input } from "@/components/ui/input"
import { useSetupWifiLeave } from "@/lib/queries"
import { ByHandFields, ByHandSwitch } from "./by-hand"
import type { Line } from "./model"
import { Mono, TextButton } from "./parts"
import { PortSelect } from "./port-select"
import { WifiPick } from "./wifi-pick"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

const ICONS = { domestic: Building, starlink: SatelliteDish }

function Tile({ line, bad }: { line: Line; bad?: boolean }) {
    const Icon = ICONS[line.id]
    return (
        <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-[9px]", bad ? "bg-destructive-soft text-destructive-text" : "bg-surface-3 text-text-secondary")}>
            <Icon className="size-[18px]" />
        </span>
    )
}

/** Home lines get a name of their own. Starlink is always Starlink. */
function LineName({ line }: { line: Line }) {
    const { answers, update } = useWizard()
    const { t } = useWords()
    const [typing, setTyping] = useState<string | null>(null)
    const pencil = useRef<HTMLButtonElement>(null)
    if (line.id === "starlink") return <h2 className="font-semibold">{line.name}</h2>

    const done = (save: boolean) => {
        if (typing === null) return
        if (save) update((a) => ({ domestic: { ...a.domestic, label: typing.trim() } }))
        setTyping(null)
        setTimeout(() => pencil.current?.focus(), 0)
    }
    if (typing !== null) {
        return (
            <Input
                autoFocus value={typing} maxLength={32} aria-label={t("line.nameLabel")} placeholder={t("line.domesticName")} className="h-7 max-w-44 px-2 text-sm"
                onChange={(e) => setTyping(e.target.value)} onBlur={() => done(true)} onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                    if (e.key !== "Enter" && e.key !== "Escape") return
                    e.preventDefault()
                    done(e.key === "Enter")
                }}
            />
        )
    }
    return (
        <div className="flex items-center gap-1">
            <h2 className="truncate font-semibold"><bdi>{line.name}</bdi></h2>
            <button
                ref={pencil} type="button" aria-label={t("line.rename", { name: line.name })} onClick={() => setTyping(answers.domestic.label || line.name)}
                className="relative flex h-[22px] w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none after:absolute after:-inset-2.5 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
                <Pencil className="size-[13px]" />
            </button>
        </div>
    )
}

export function LineHead({ line, sub, end, bad, rename }: { line: Line; sub: ReactNode; end?: ReactNode; bad?: boolean; rename?: boolean }) {
    return (
        <div className="flex flex-wrap items-center gap-3">
            <Tile line={line} bad={bad} />
            <div className="min-w-0 flex-1 basis-24">
                {rename ? <LineName line={line} /> : <h2 className="truncate font-semibold"><bdi>{line.name}</bdi></h2>}
                <p className="text-sm leading-[1.125rem] text-text-secondary">{sub}</p>
            </div>
            {end && <div className="ms-auto shrink-0">{end}</div>}
        </div>
    )
}

function ViaChoice({ line, onChange }: { line: Line; onChange: (via: Line["via"]) => void }) {
    const { t } = useWords()
    return (
        <div role="radiogroup" aria-label={t("line.via", { name: line.name })} className="flex overflow-hidden rounded-md border border-border has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/30">
            {(["cable", "wifi"] as const).map((via) => (
                <label
                    key={via}
                    className={cn(
                        "flex cursor-pointer items-center px-3 py-1.5 text-sm not-first:border-s not-first:border-border max-md:h-[42px]",
                        line.via === via ? "bg-surface-3 font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                >
                    <input type="radio" name={`via-${line.id}`} className="sr-only" checked={line.via === via} onChange={() => onChange(via)} />
                    {t(`line.${via}`)}
                </label>
            ))}
        </div>
    )
}

/** One internet line with everything that can be set on it, or folded to one row while it needs nothing. */
export function LineCard({ line, folded, onOpen, onPick }: { line: Line; folded: boolean; onOpen: () => void; onPick: (portId: number) => void }) {
    const { answers, update, setSecret, model, detection } = useWizard()
    const { t, shortFact } = useWords(detection.running)
    const leave = useSetupWifiLeave()
    const card = model.joinCard(line.id)
    const box = useRef<HTMLElement>(null)
    const pressed = useRef(false)
    // the button that opened it is gone now
    useEffect(() => {
        if (!folded && pressed.current) box.current?.querySelector<HTMLElement>("[role=combobox],[role=radio],ul button,[role=switch]")?.focus()
        pressed.current = false
    }, [folded])

    const change = (via: Line["via"]) => {
        if (via === line.via) return
        if (via === "cable") {
            // Off the network again, so the card is free for the home.
            if (answers[line.id].join && !answers[line.id].knownWifi) leave.mutate()
            setSecret(line.id, "")
        }
        update((a) => ({ [line.id]: { ...a[line.id], via, port: null, join: null, byHand: null } }))
    }
    const used = model.lines.length > 1 ? t(`line.used.${line.id}`) : t("line.used.all")
    const summary = () => {
        if (line.via === "wifi") return answers[line.id].join ? t("line.overWifi", { name: answers[line.id].join!.ssid }) : t("why.pickWifi", { name: line.name })
        if (!line.port) return t("why.port", { name: line.name })
        return <><Mono>{line.portName}</Mono>{t("line.portFact", { fact: line.problem && line.problem !== "cable" ? t("shortFact.byHand") : shortFact(line.port) })}</>
    }
    const air = line.via === "wifi" && card
    const open = () => {
        pressed.current = true
        onOpen()
    }
    return (
        <section ref={box} aria-label={line.name}>
            <LineHead
                line={line} rename={!folded} sub={<Swap on={folded}>{folded ? summary() : used}</Swap>}
                end={folded
                    ? <TextButton aria-label={t("changeOf", { what: line.name })} onClick={open}>{t("change")}</TextButton>
                    : (card || line.via === "wifi") && <ViaChoice line={line} onChange={change} />}
            />
            <Reveal open={!folded} className="flex flex-col gap-3 pt-3 max-md:gap-2.5 max-md:pt-2.5">
                <Swap as="div" fit on={air ? card.interface_id : "cable"}>
                    {air
                        ? <WifiPick key={card.interface_id} line={line} card={card.interface_id} />
                        : <PortSelect line={line} onPick={(p) => onPick(p.interface_id)} />}
                </Swap>
                <ByHandSwitch line={line} />
                <Reveal open={answers[line.id].byHand !== null}><ByHandFields line={line} /></Reveal>
            </Reveal>
        </section>
    )
}
