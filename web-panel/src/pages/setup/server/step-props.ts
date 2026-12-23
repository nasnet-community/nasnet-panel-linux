import type { ServerRun, SetupView } from "@/lib/types/setup"
import type { Answers } from "./answers"
import type { Step } from "./steps"

export type ChangeWhat = "address" | "person" | "connection"

export interface GoOptions {
    replace?: boolean
    /** Opens this dialog on the review. */
    change?: ChangeWhat
}

export interface StepProps {
    step: Step
    view: SetupView | undefined
    answers: Answers
    update: (change: Partial<Answers>) => void
    go: (step: Step, options?: GoOptions) => void
    run: ServerRun | undefined
    /** The run can't be read right now. */
    lost: boolean
    apply: Apply
    /** Ends the wizard and opens another page. */
    leave: (to: string) => void
}

export interface Apply {
    start: (ask: { port: number; runPort: number; runOpens: boolean }) => void
    busy: boolean
    /** Why the last one was refused, from the server. */
    refused: unknown
    refusedAt: number
}
