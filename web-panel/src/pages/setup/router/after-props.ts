import type { SetupRequest, SetupRun } from "@/lib/types/setup"
import type { Answers, Secrets } from "./answers"
import type { Model } from "./model"
import type { Handover } from "./handover"

/** What every page after "Apply setup" gets. */
export interface AfterProps {
    run: SetupRun
    model: Model
    answers: Answers
    secrets: Secrets
    handover: Handover
    /** The router doesn't answer this page right now. */
    lost: boolean
    applying: boolean
    apply: (req: SetupRequest) => void
}
