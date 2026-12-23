import { useTranslation } from "react-i18next"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { DetectPort } from "@/lib/types/setup"
import type { Line } from "./model"
import { Mono } from "./parts"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

/** Every port with what the check found on it. */
export function PortSelect({ line, onPick }: { line: Line; onPick: (port: DetectPort) => void }) {
    const { model, detection } = useWizard()
    const { i18n } = useTranslation()
    const { t, fact } = useWords(detection.running)
    const waiting = line.port?.cable && line.problem && line.problem !== "cable" && !line.port.address
    return (
        <Select
            dir={i18n.dir()}
            value={line.portId === null ? "" : String(line.portId)}
            onValueChange={(id) => {
                const port = model.ports.find((p) => String(p.interface_id) === id)
                if (port) onPick(port)
            }}
        >
            <SelectTrigger className="w-full data-[size=default]:h-11 [&>span]:min-w-0" aria-label={t("line.port", { name: line.name })}>
                <SelectValue placeholder={t("line.pickPort")}>
                    {line.port && (
                        <span className="flex min-w-0 items-center gap-2.5">
                            <Mono className="font-semibold">{line.portName}</Mono>
                            <span className="truncate text-sm text-text-secondary">{waiting ? t("fact.waiting") : fact(line.port)}</span>
                        </span>
                    )}
                </SelectValue>
            </SelectTrigger>
            <SelectContent>
                {model.ports.map((p) => {
                    const theirs = model.lines.find((l) => l.id !== line.id && l.portId === p.interface_id)
                    return (
                        <SelectItem key={p.interface_id} value={String(p.interface_id)} description={theirs ? t("line.swapsWith", { name: theirs.name }) : fact(p)}>
                            <Mono>{p.if_name}</Mono>
                        </SelectItem>
                    )
                })}
            </SelectContent>
        </Select>
    )
}
