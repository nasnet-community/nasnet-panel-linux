import { useEffect, useRef, useState } from "react"
import { ArrowUpDown, Info, RefreshCw } from "lucide-react"
import { Button } from "@nasnet-community/ui"
import { Fit, Reveal } from "@/components/motion"
import type { LineId } from "./answers"
import { LineCard, LineHead } from "./line-editor"
import { other, type Line } from "./model"
import { CheckRow, ErrorText, Mono, Note, PortNames, TextButton } from "./parts"
import { Screen, WHY_ID } from "./shell"
import { UnplugDialog } from "./unplug-dialog"
import { Unread } from "./unread"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

const Rule = () => <div className="h-px bg-border" />

export function StepWan() {
    const w = useWizard()
    const { answers, model: m, detection: d, reading, update, next } = w
    const { t, fact, shortFact } = useWords(d.running)
    const [byChoice, setByChoice] = useState(false)
    const [open, setOpen] = useState<LineId | null>(null)
    const [unplug, setUnplug] = useState(false)

    const missing = m.lines.filter((l) => l.problem === "port" || (l.via === "cable" && l.port && !l.port.cable && !l.unplugged))
    const looking = d.looking && !byChoice && !unplug && m.lines.some((l) => l.portId === null)
    const problem = !looking && !byChoice && !unplug && !!d.settled && missing.length > 0

    // A cable that was just plugged in is worth a look, once.
    const fresh = d.detect && !d.running && !d.looking && !unplug
        ? d.ports.filter((p) => p.cable && p.state === "waiting" && p.kind !== "wifi").map((p) => `${p.interface_id}:${p.cable_changed_at}`).join()
        : ""
    const looked = useRef("")
    const { check } = d
    useEffect(() => {
        if (!fresh || fresh === looked.current) return
        looked.current = fresh
        check(false)
    }, [fresh, check])

    /** A port holds one line, so taking the other's port trades places. */
    const pick = (id: LineId, portId: number) => update((a) => ({
        [id]: { ...a[id], port: portId },
        ...(m.line(other(id))?.portId === portId ? { [other(id)]: { ...a[other(id)], port: m.line(id)?.portId ?? null } } : {}),
    }))

    const keepPorts = () => update((a) => Object.fromEntries(m.lines.map((l) => [l.id, { ...a[l.id], port: l.portId }])))

    const stuck = m.lines.find((l) => l.problem)
    // Without the list nobody knows which ports there are, or which card joins the Wi-Fi.
    const unread = !reading.ports.known || (!reading.wifi.known && m.lines.some((l) => l.via === "wifi"))
    const why = unread ? t(reading.ports.failed || reading.wifi.failed ? "why.unread" : "unread.reading") : stuck && (stuck.empty ? t(`why.empty.${stuck.problem as "address"}`) : t(`why.${stuck.problem!}`, { name: stuck.name }))

    const frame = { id: looking ? "wan-looking" : problem ? "wan-problem" : "wan", back: <Button variant="outline" onClick={w.back}>{t("back")}</Button> }

    if (looking) {
        const left = d.detect?.seconds_left ?? 0
        return (
            <Screen
                {...frame} title={t("looking.title")} lead={t("looking.lead")}
                why={left > 0 ? t("looking.left", { count: left }) : t("looking.almost")}
                next={<Button type="submit" disabled aria-describedby={WHY_ID}>{t("next")}</Button>}
                view={{ stage: "looking", current: 1, marked: d.ports.find((p) => p.state === "checking")?.interface_id }}
                say={d.ports.filter((p) => p.state === "checking").map((p) => `${p.if_name}: ${fact(p)}`).join()}
            >
                <ul>
                    {d.ports.map((p) => (
                        <CheckRow key={p.interface_id} state={!p.cable || p.state === "waiting" ? "todo" : p.state === "checking" ? "busy" : "ok"} title={<Mono>{p.if_name}</Mono>} text={fact(p)} />
                    ))}
                </ul>
                <p><TextButton onClick={() => setByChoice(true)}>{t("looking.byHand")}</TextButton></p>
            </Screen>
        )
    }

    if (problem) {
        const found = m.lines.filter((l) => !missing.includes(l))
        const empty = m.ports.filter((p) => !p.cable && !m.lines.some((l) => l.portId === p.interface_id && l.port?.cable)).map((p) => p.if_name)
        const goOn = (line: Line) => {
            update((a) => ({
                setup: line.id === "starlink" ? "starlink_only" : "domestic_only",
                [line.id]: { ...a[line.id], port: line.portId },
                [other(line.id)]: { ...a[other(line.id)], port: null, via: "cable", join: null, byHand: null },
            }))
            next()
        }
        const joinLink = (l: Line) => m.joinCard(l.id) && (
            <TextButton
                onClick={() => {
                    setOpen(l.id)
                    setByChoice(true)
                    update((a) => ({ [l.id]: { ...a[l.id], via: "wifi", port: null, join: null, byHand: null } }))
                }}
            >
                {t("problem.joinWifi")}
            </TextButton>
        )
        const names = missing.map((l) => l.name)
        const text = (line: Line) => {
            if (line.port) return <>{t("problem.cableOut", { name: line.name })} <Mono>{line.portName}</Mono></>
            if (empty.length === 0) return t(line.id === "starlink" ? "problem.noneFreeDish" : "problem.noneFree", { name: line.name })
            return (
                <>
                    {t("problem.ports", { count: empty.length })} <PortNames names={empty} /> {t("problem.empty", { count: empty.length })}{" "}
                    {t(`problem.${line.id === "starlink" ? "plugDish" : "plug"}.${empty.length === 1 ? "one" : empty.length === 2 ? "two" : "many"}`, { name: line.name })}
                </>
            )
        }
        return (
            <Screen
                {...frame}
                title={found.length > 0 ? t("problem.oneFound") : names.length > 1 ? t("problem.noneFound") : t("problem.notFound", { name: names[0] })}
                lead={found.length > 0 ? t("problem.lead", { found: found[0].name, missing: names[0] }) : t("problem.leadNone")}
                why={t("why.cable", { name: names[0] })}
                next={<Button type="submit" disabled aria-describedby={WHY_ID}>{t("next")}</Button>}
                view={{ stage: "wan", current: 1, markEmpty: true }}
            >
                <div className="flex flex-col gap-5">
                    {found.map((l) => (
                        <LineHead
                            key={l.id} line={l} sub={l.via === "wifi" ? t("line.overWifi", { name: answers[l.id].join?.ssid ?? "" }) : <><Mono>{l.portName}</Mono>{t("line.portFact", { fact: l.port ? shortFact(l.port) : "" })}</>}
                            end={<TextButton aria-label={t("changeOf", { what: l.name })} onClick={() => { setByChoice(true); setOpen(l.id) }}>{t("change")}</TextButton>}
                        />
                    ))}
                    {found.length > 0 && <Rule />}
                    {missing.map((l) => (
                        <section key={l.id} aria-label={l.name} className="flex flex-col gap-3">
                            <LineHead line={l} bad sub={t("problem.waiting")} end={<span className="text-sm font-semibold text-destructive-text">{t("problem.missing")}</span>} />
                            <p className="text-sm text-pretty text-text-secondary">{text(l)}</p>
                            {missing.length > 1 && joinLink(l)}
                        </section>
                    ))}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <Button variant="outline" className="max-md:h-11" onClick={() => d.check(true)} loading={d.looking}><RefreshCw />{t("wan.checkAgain")}</Button>
                        {missing.length === 1 && joinLink(missing[0])}
                        <TextButton onClick={() => { setByChoice(true); setOpen(null) }}>{t("looking.byHand")}</TextButton>
                    </div>
                    {reading.wifi.failed && <Unread what="wifi" reading={reading.wifi} />}
                    {found.length > 0 && missing.length > 0 && (
                        <>
                            <Rule />
                            <div>
                                <h2 className="font-semibold">{t("problem.without", { name: names[0] })}</h2>
                                <p className="text-sm text-pretty text-text-secondary">{t(`problem.goOn.${found[0].id}`, { name: found[0].name })}</p>
                                <p className="mt-2"><TextButton onClick={() => goOn(found[0])}>{t("problem.oneLine")}</TextButton></p>
                            </div>
                        </>
                    )}
                    {m.lines.length === 1 && (
                        <>
                            <Rule />
                            <p><TextButton onClick={w.back}>{t("problem.otherSetup")}</TextButton></p>
                        </>
                    )}
                </div>
            </Screen>
        )
    }

    const suggestion = d.settled?.suggestion
    const asFound = suggestion && m.lines.every((l) => l.portId === (l.id === "domestic" ? suggestion.domestic_id : suggestion.starlink_id))
    const special = m.lines.find((l) => answers[l.id].byHand) ?? m.lines.find((l) => l.via === "wifi")
    const lead = () => {
        if (m.lines.some((l) => answers[l.id].byHand && l.via === "cable")) return t("wan.leadByHand")
        const air = m.lines.find((l) => l.via === "wifi")
        if (air) return t("wan.leadWifi", { name: air.name })
        if (d.error && !d.settled) return t(reading.ports.failed ? "unread.ports" : "wan.leadNoCheck")
        if (!asFound) return answers.again ? t("wan.leadAgain") : t("wan.leadPicked")
        if (m.lines.length > 1) return suggestion.sure ? t("wan.leadSure") : t("wan.leadGuess")
        return m.lines[0].id === "starlink" && suggestion.sure ? t("wan.leadSureOne") : t("wan.leadOne", { name: m.lines[0].name })
    }
    // Two open lines fit as long as both are plain; one that needs work gets the room.
    const focus = open ?? special?.id ?? null
    const plain = m.lines.every((l) => l.via === "cable" && !answers[l.id].byHand)
    const canUnplug = m.lines.some((l) => l.via === "cable") && !!d.detect
    const cardBusy = m.hasRadio && !m.card && m.lines.some((l) => l.via === "wifi" && answers[l.id].join)

    return (
        <>
            <Screen
                {...frame} title={m.lines.length > 1 ? t("wan.title") : t("wan.titleOne")} lead={lead()} why={why}
                next={<Button type="submit" disabled={!!stuck || unread} aria-describedby={WHY_ID}>{t("next")}</Button>}
                onSubmit={() => {
                    if (stuck || unread) return
                    keepPorts()
                    next()
                }}
                view={{ stage: "wan", current: 1 }}
            >
                <Fit on={`${focus} ${plain}`} className="flex flex-col gap-[18px]">
                    {m.lines.map((l, i) => {
                        const folded = m.lines.length > 1 && !plain && focus !== l.id
                        return (
                            <div key={l.id} className="contents">
                                {i > 0 && (plain ? (
                                    <div className="flex items-center gap-3">
                                        <span className="h-px flex-1 bg-border" />
                                        <Button variant="outline" size="sm" className="max-md:h-11" disabled={m.lines.some((x) => x.portId === null)} onClick={() => pick(l.id, m.lines[0].portId!)}>
                                            <ArrowUpDown />{t("wan.swap")}
                                        </Button>
                                        <span className="h-px flex-1 bg-border" />
                                    </div>
                                ) : <Rule />)}
                                <LineCard line={l} folded={folded} onOpen={() => setOpen(l.id)} onPick={(p) => pick(l.id, p)} />
                            </div>
                        )
                    })}
                </Fit>
                {reading.wifi.failed && <Unread what="wifi" reading={reading.wifi} />}
                <Reveal open={d.lost}><ErrorText>{t("wan.lost")}</ErrorText></Reveal>
                <Reveal open={!!cardBusy}><Note icon={Info}>{t("wan.cardBusy", { name: m.lines.find((l) => l.via === "wifi")?.name ?? "" })}</Note></Reveal>
                <Reveal open={canUnplug && plain}><p><TextButton onClick={() => setUnplug(true)}>{t("wan.unsure")}</TextButton></p></Reveal>
                {!d.settled && d.error && (
                    <p><Button variant="outline" className="max-md:h-11" loading={d.looking} onClick={reading.ports.again}><RefreshCw />{t("wan.checkAgain")}</Button></p>
                )}
            </Screen>
            {unplug && <UnplugDialog onClose={() => setUnplug(false)} onUse={(id, port) => { pick(id, port); setUnplug(false) }} />}
        </>
    )
}
