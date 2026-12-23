import { useId, useRef } from "react"
import { useTranslation } from "react-i18next"
import { CircleAlert } from "lucide-react"
import { toast } from "@/lib/toast"
import type { OpenPortRequest } from "@/lib/types/setup"
import { cn } from "@/lib/utils"
import { Command, TextButton } from "@/pages/setup/server/parts"
import { portText } from "./connections"
import type { KeepNote, PortNote } from "./ports"
import { useOpenPort } from "./use-server"

interface PortProblemProps {
    target: OpenPortRequest
    note: PortNote
    keep: KeepNote
    /** Where the keyboard goes on when this is gone. */
    focusNext: () => void
    className?: string
}

/** Says that nobody can get in yet, and tries the port once more. */
export function PortProblem({ target, note, keep, focusNext, className }: PortProblemProps) {
    const { t } = useTranslation("server")
    const id = useId()
    const button = useRef<HTMLButtonElement>(null)
    const open = useOpenPort(keep, () => { if (document.activeElement === button.current) focusNext() })
    const text = portText(note, t)
    if (note.state === "unknown") return <p className={cn("text-sm text-pretty text-text-secondary", className)}>{text}</p>
    // Nothing here can tell whether it was run, so the person says so.
    const ran = () => {
        if (document.activeElement === button.current) focusNext()
        keep(target, null)
        toast.success(t("toast.portByHand", { port: note.port }))
    }
    if (note.command) {
        return (
            <div className={cn("text-sm", className)}>
                <p id={id} className="flex gap-1.5 text-pretty">
                    <CircleAlert aria-hidden className="mt-[3px] size-3.5 shrink-0 text-warning-text" />
                    <span><span className="text-warning-text">{text}</span> {t("firewall.run")}</span>
                </p>
                <Command className="mt-2">{note.command}</Command>
                <p className="mt-2"><TextButton ref={button} aria-describedby={id} onClick={ran}>{t("firewall.ran")}</TextButton></p>
            </div>
        )
    }
    return (
        <div className={cn("flex gap-1.5 text-sm", className)}>
            <CircleAlert aria-hidden className="mt-[3px] size-3.5 shrink-0 text-destructive-text" />
            <p className="min-w-0 text-pretty">
                <span id={id} className="text-destructive-text">{text}</span>{" "}
                {/* It stays pressable for the keyboard, but asks only once at a time. */}
                <TextButton
                    ref={button}
                    aria-describedby={id}
                    aria-disabled={open.isPending}
                    className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                    onClick={() => { if (!open.isPending) open.mutate({ target, note }) }}
                >
                    {t(open.isPending ? "firewall.opening" : "firewall.open")}
                </TextButton>
            </p>
        </div>
    )
}
