import { TriangleAlert } from "lucide-react"
import { Reveal } from "@/components/motion"
import type { Verdict } from "@/lib/types/network"
import { ErrorText } from "./parts"
import { verdictText } from "./use-plan"

/** What the router says about one answer, right under it. */
export function VerdictLines({ verdicts, id }: { verdicts: Verdict[]; id?: string }) {
    return (
        <Reveal open={verdicts.length > 0} id={id} className="mt-1.5 flex flex-col gap-1 font-normal">
            {verdicts.map((v, i) => v.level === "reject" ? <ErrorText key={i}><bdi>{verdictText(v)}</bdi></ErrorText> : (
                <span key={i} className="flex gap-1.5 text-sm leading-[1.125rem] text-warning-text">
                    <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <bdi>{verdictText(v)}</bdi>
                </span>
            ))}
        </Reveal>
    )
}
