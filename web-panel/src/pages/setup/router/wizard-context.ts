import { createContext, useContext } from "react"
import type { Verdict } from "@/lib/types/network"
import type { SetupPlan, SetupRequest } from "@/lib/types/setup"
import type { AnswerChange, Answers, Secrets } from "./answers"
import type { Model, Step } from "./model"
import type { Standing } from "./standing"
import type { Detection } from "./use-detection"

/** A list the router has to give first. One that didn't come is not an empty one. */
export interface Reading {
    known: boolean
    failed: boolean
    busy: boolean
    again: () => void
}

export interface Wizard {
    answers: Answers
    secrets: Secrets
    update: (change: AnswerChange) => void
    setSecret: (key: keyof Secrets, value: string) => void
    model: Model
    detection: Detection
    /** The setup in use, when this is a second one. */
    standing: Standing | null
    reading: { ports: Reading; wifi: Reading }
    /** What these answers would become, with some of them changed. */
    request: (change?: Partial<Answers>, secrets?: Partial<Secrets>, confirmed?: boolean) => SetupRequest
    plan: (req: SetupRequest) => Promise<SetupPlan>
    /** `fromReview` leads back to the review afterwards. */
    go: (step: Step, fromReview?: boolean) => void
    /** The step after this one, or straight back to the review it was opened from. */
    next: () => void
    back: () => void
    apply: (req: SetupRequest) => void
    applying: boolean
    /** Why the last try to apply was turned down, until an answer changes. */
    refused: { verdicts: Verdict[]; message: string } | null
    /** Saves "later" and leaves for the dashboard. */
    leave: () => void
    leaving: boolean
}

export const WizardContext = createContext<Wizard | null>(null)

export function useWizard(): Wizard {
    const value = useContext(WizardContext)
    if (!value) throw new Error("useWizard must be used inside the setup wizard")
    return value
}
