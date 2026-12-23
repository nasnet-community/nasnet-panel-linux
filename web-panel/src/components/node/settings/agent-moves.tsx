import { useState } from "react"
import { Check, CircleAlert, Loader2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { moveAgentPort, moveNodeAddress, switchNodeConnectMode, type AgentMove } from "@/lib/api/nodes"
import { AddressPrompt } from "@/components/settings-page/address-prompt"
import { toast } from "@/lib/toast"
import type { Node } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"

type Step = { id: NonNullable<AgentMove["step"]>; label: string }

const PORT_STEPS: Step[] = [
    { id: "open", label: "port.open" },
    { id: "switch", label: "port.switch" },
    { id: "close", label: "port.close" },
]
const MODE_STEPS: Step[] = [
    { id: "write", label: "mode.write" },
    { id: "connect", label: "mode.connect" },
    { id: "confirm", label: "mode.confirm" },
]

/** The steps of a move, marked once it has ended. */
function MoveSteps({ steps, result }: { steps: Step[]; result: AgentMove | null }) {
    const { t } = useTranslation("node")
    const stop = result?.step ? steps.findIndex(s => s.id === result.step) : -1
    return (
        <ol className="space-y-2.5">
            {steps.map((s, i) => {
                const state = !result ? "pending"
                    : stop < 0 ? "done"
                    : i < stop ? "done"
                    : i === stop ? (result.moved ? "warn" : "failed")
                    : "skipped"
                return (
                    <li key={s.id} className={cn("flex items-center gap-2.5 text-sm", state === "pending" || state === "skipped" ? "text-muted-foreground" : "text-foreground")}>
                        <span className={cn(
                            "flex size-5 shrink-0 items-center justify-center rounded-full border",
                            state === "done" && "border-emerald-500 bg-emerald-500 text-white",
                            state === "failed" && "border-red-500 bg-red-500 text-white",
                            state === "warn" && "border-amber-500 bg-amber-500 text-white",
                            (state === "pending" || state === "skipped") && "border-border",
                        )}>
                            {state === "done" && <Check className="size-3" aria-hidden />}
                            {state === "failed" && <X className="size-3" aria-hidden />}
                            {state === "warn" && <CircleAlert className="size-3" aria-hidden />}
                        </span>
                        <span className={cn(state === "skipped" && "line-through")}>{t(`agentMoves.steps.${s.label}`)}</span>
                    </li>
                )
            })}
        </ol>
    )
}

function useMove(run: () => Promise<AgentMove>, onDone: (r: AgentMove) => void) {
    const [busy, setBusy] = useState(false)
    const [result, setResult] = useState<AgentMove | null>(null)
    // a run passed here wins over the one the hook was made with
    const start = async (now?: () => Promise<AgentMove>) => {
        setBusy(true)
        setResult(null)
        try {
            const r = await (now ?? run)()
            setResult(r)
            if (r.moved && !r.step) toast.success(r.message)
            else if (r.moved) toast.warning(r.message)
            else toast.error(r.message)
            onDone(r)
        } catch (err) {
            const message = err instanceof Error ? err.message : i18n.t("node:agentMoves.didntRun")
            toast.error(message)
        } finally {
            setBusy(false)
        }
    }
    return { busy, result, start, reset: () => setResult(null) }
}

async function unwrap(p: Promise<{ success: boolean; data?: AgentMove; error?: string }>): Promise<AgentMove> {
    const res = await p
    if (!res.success || !res.data) throw new Error(res.error || i18n.t("node:agentMoves.didntRun"))
    return res.data
}

function portProblem(raw: string, node: Pick<Node, "agent_port" | "api_port">): string {
    const v = raw.trim()
    if (!v) return i18n.t("node:agentMoves.portEmpty")
    if (!/^\d+$/.test(v)) return i18n.t("node:agentMoves.portRange")
    const n = Number(v)
    if (n < 1 || n > 65535) return i18n.t("node:agentMoves.portRange")
    if (n === node.agent_port) return i18n.t("node:agentMoves.portSame")
    if (n === node.api_port) return i18n.t("node:agentMoves.portApi")
    return ""
}

/** Moves the agent to another port: the old one stays open until the panel is in on the new one. */
export function AgentPortDialog({ node, open, onOpenChange, onMoved }: {
    node: Node
    open: boolean
    onOpenChange: (open: boolean) => void
    onMoved: () => void
}) {
    const { t } = useTranslation("node")
    const [value, setValue] = useState("")
    const [touched, setTouched] = useState(false)
    const problem = portProblem(value, node)
    const move = useMove(() => unwrap(moveAgentPort(node.id, Number(value.trim()))), r => { if (r.moved) onMoved() })
    const ended = move.result !== null
    const close = (o: boolean) => {
        if (move.busy) return
        if (!o) { setValue(""); setTouched(false); move.reset() }
        onOpenChange(o)
    }

    return (
        <Dialog open={open} onOpenChange={close}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{move.busy || ended ? t("agentMoves.movingPort", { port: value.trim() }) : t("agentMoves.changePortTitle")}</DialogTitle>
                    <DialogDescription>
                        {t("agentMoves.portDescription", { port: node.agent_port })}
                    </DialogDescription>
                </DialogHeader>
                {move.busy || ended ? (
                    <div className="space-y-4">
                        {move.busy && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />{t("agentMoves.halfMinute")}</p>}
                        <MoveSteps steps={PORT_STEPS} result={move.result} />
                        {move.result && <p className={cn("rounded-md px-3 py-2 text-sm", move.result.moved && !move.result.step ? "bg-emerald-500/10" : move.result.moved ? "bg-amber-500/10" : "bg-red-500/10")}>{move.result.message}</p>}
                        <DialogFooter><Button type="button" onClick={() => close(false)} disabled={move.busy}>{ended ? t("agentMoves.done") : t("agentMoves.moving")}</Button></DialogFooter>
                    </div>
                ) : (
                    <form className="space-y-4" onSubmit={e => { e.preventDefault(); setTouched(true); if (!problem) void move.start() }}>
                        <div className="space-y-1.5">
                            <Label htmlFor="agent-port">{t("agentMoves.newPort")}</Label>
                            <Input
                                id="agent-port" type="number" inputMode="numeric" min={1} max={65535} placeholder={String(node.agent_port)}
                                value={value} onChange={e => setValue(e.target.value)} onBlur={() => setTouched(true)}
                                aria-invalid={touched && !!value && !!problem} aria-describedby="agent-port-hint" className="h-11 font-mono sm:h-9" autoFocus
                            />
                            <p id="agent-port-hint" className={touched && value && problem ? "text-xs text-red-500" : "text-xs text-muted-foreground"}>
                                {touched && value && problem ? problem : t("agentMoves.portHint")}
                            </p>
                        </div>
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => close(false)}>{t("dangerZone.cancel")}</Button>
                            <Button type="submit" disabled={!!problem}>{t("agentMoves.changePort")}</Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}

/** Switches between direct and reverse; the agent goes back by itself if it can't connect under the new mode. */
export function ConnectModeDialog({ node, open, onOpenChange, onSwitched }: {
    node: Node
    open: boolean
    onOpenChange: (open: boolean) => void
    onSwitched: () => void
}) {
    const { t } = useTranslation("node")
    const target = (node.connect_mode || "direct") === "direct" ? "reverse" : "direct"
    const move = useMove(() => unwrap(switchNodeConnectMode(node.id, target)), r => { if (r.moved) onSwitched() })
    const ended = move.result !== null
    const close = (o: boolean) => {
        if (move.busy) return
        if (!o) move.reset()
        onOpenChange(o)
    }

    return (
        <Dialog open={open} onOpenChange={close}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{move.busy || ended ? t(`agentMoves.switching.${target}`) : t(`agentMoves.switchMode.${target}`)}</DialogTitle>
                    <DialogDescription>
                        {target === "reverse"
                            ? t("agentMoves.reverseDescription")
                            : t("agentMoves.directDescription", { port: node.agent_port })}
                    </DialogDescription>
                </DialogHeader>
                {move.busy || ended ? (
                    <div className="space-y-4">
                        {move.busy && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />{t("agentMoves.couplingMinutes")}</p>}
                        <MoveSteps steps={MODE_STEPS} result={move.result} />
                        {move.result && <p className={cn("rounded-md px-3 py-2 text-sm", move.result.moved ? "bg-emerald-500/10" : "bg-red-500/10")}>{move.result.message}</p>}
                        <DialogFooter><Button type="button" onClick={() => close(false)} disabled={move.busy}>{ended ? t("agentMoves.done") : t("agentMoves.switchingEllipsis")}</Button></DialogFooter>
                    </div>
                ) : (
                    <>
                        <p className="rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                            {t(`agentMoves.revertNote.${(node.connect_mode || "direct") === "reverse" ? "reverse" : "direct"}`)}
                        </p>
                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={() => close(false)}>{t("dangerZone.cancel")}</Button>
                            <Button type="button" onClick={() => void move.start()}>{target === "reverse" ? t("settings.agent.switchToReverse") : t("settings.agent.switchToDirect")}</Button>
                        </DialogFooter>
                    </>
                )}
            </DialogContent>
        </Dialog>
    )
}

const ADDRESS_STEPS: Step[] = [
    { id: "reach", label: "address.reach" },
    { id: "certificate", label: "address.certificate" },
    { id: "switch", label: "address.switch" },
]

/** Asks for a node's new address, then moves the panel there once the node answers as itself. */
export function AddressChange({ node, open, onOpenChange, onMoved }: {
    node: Node
    open: boolean
    onOpenChange: (open: boolean) => void
    onMoved: () => void
}) {
    const { t } = useTranslation("node")
    const [target, setTarget] = useState("")
    const direct = (node.connect_mode || "direct") === "direct"
    const move = useMove(() => unwrap(moveNodeAddress(node.id, target)), r => { if (r.moved) onMoved() })
    const begin = (address: string) => {
        setTarget(address)
        void move.start(() => unwrap(moveNodeAddress(node.id, address)))
    }
    const running = move.busy || move.result !== null
    const close = () => { if (!move.busy) { move.reset(); setTarget("") } }

    return (
        <>
            <AddressPrompt
                open={open}
                onOpenChange={onOpenChange}
                current={node.ip}
                description={direct
                    ? t("agentMoves.addressDirect")
                    : t("agentMoves.addressReverse")}
                warning={t("agentMoves.addressWarning")}
                onSubmit={begin}
            />
            <Dialog open={running} onOpenChange={o => { if (!o) close() }}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{t("agentMoves.movingNode", { name: node.name, target })}</DialogTitle>
                        <DialogDescription>{t("agentMoves.addressNothingChanges")}</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4">
                        {move.busy && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />{t("agentMoves.halfMinute")}</p>}
                        {direct && <MoveSteps steps={ADDRESS_STEPS} result={move.result} />}
                        {move.result && <p className={cn("rounded-md px-3 py-2 text-sm", move.result.moved ? "bg-emerald-500/10" : "bg-red-500/10")}>{move.result.message}</p>}
                        <DialogFooter><Button type="button" onClick={close} disabled={move.busy}>{move.result ? t("agentMoves.done") : t("agentMoves.moving")}</Button></DialogFooter>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    )
}
