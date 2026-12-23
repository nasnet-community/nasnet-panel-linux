import type { CSSProperties } from "react"
import { useTranslation } from "react-i18next"
import { Swap } from "@/components/motion"
import { cn } from "@/lib/utils"
import { pictureUrl } from "./pictures"
import { stripScene, type StripInput, type StripPort } from "./port-strip-scene"
import { Stage } from "./stage"
import { useDark } from "./use-dark"
import { useRoom } from "./use-room"

export interface PortStripProps {
    ports: StripPort[]
    wifi?: StripPort
    /** Written on the box, "This router" when left out. */
    name?: string
    className?: string
}

/** The ports of this router up close, with what each one is for. */
export function PortStrip({ ports, wifi, name, className }: PortStripProps) {
    const { t } = useTranslation("machine")
    const dark = useDark()
    const [ref, room] = useRoom()
    const all = wifi ? [...ports, wifi] : ports
    // under the middle of its cable, like the words above it
    const centred = (p: StripPort) => (p.action ? { ...p, action: <span className="flex justify-center">{p.action}</span> } : p)
    const input: StripInput = { ports: ports.map(centred), wifi: wifi && centred(wifi), name: name ?? t("thisRouter") }
    const at = room === null ? null : stripScene(input, room)
    const said = (p: StripPort) => t("say.stripPort", {
        port: p.name,
        what: p.detail ? `${p.title}, ${p.detail}` : p.title,
        state: t(`port.${p === wifi ? (p.use?.state === "live" ? "works" : "unknown") : p.state}`),
    })

    return (
        <div ref={ref} className={className}>
            {at && (
                <div className="relative">
                    <div aria-hidden style={{ position: "absolute", overflow: "hidden", borderRadius: 8, left: at.strip.x, top: at.strip.y, width: at.strip.w, height: at.strip.h } as CSSProperties}>
                        <img
                            className="mc-pic"
                            src={pictureUrl(at.picture.name, dark ? "dark" : "light")}
                            alt=""
                            draggable={false}
                            style={{ left: at.picture.x - at.strip.x, top: at.picture.y - at.strip.y, width: at.picture.w, height: at.picture.h }}
                        />
                    </div>
                    <Stage
                        scene={(width) => stripScene(input, width)}
                        text={at.listed ? t("say.router", { name: input.name }) : [t("say.strip"), ...all.map(said)].join(" ")}
                        interactive={!at.listed}
                    />
                </div>
            )}
            {at?.listed && (
                <ul className="mt-3 divide-y divide-border-subtle border-t border-border-subtle">
                    {all.map((p) => (
                        <li key={p.id} className="flex min-h-14 items-center gap-3 py-2">
                            <span className={cn("w-20 shrink-0 font-mono text-xs text-text-secondary", !p.name.includes(", ") && "truncate")} dir="ltr" title={p.name}>{p.name}</span>
                            <div className="min-w-0 flex-1">
                                <Swap as="div" on={p.title}><span className="block truncate text-sm font-semibold">{p.title}</span></Swap>
                                {(p.detail || p.tech) && <span className="block text-xs text-text-secondary">{[p.detail, p.tech].filter(Boolean).join(", ")}</span>}
                            </div>
                            {p.action}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    )
}
