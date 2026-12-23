import type { LucideIcon } from "lucide-react"
import { Swap } from "@/components/motion"
import { toneText, type Tone } from "./tone"

/** A state is always a picture and a word, never only a colour. */
export function StateWord({ tone, icon: Icon, children }: { tone: Tone; icon: LucideIcon; children: string }) {
    return <Swap on={children}><span className={`inline-flex items-center gap-1.5 font-medium ${toneText(tone)}`}><Icon className="size-4 shrink-0" aria-hidden />{children}</span></Swap>
}
