export type Tone = "good" | "warn" | "bad" | "quiet"

const TEXT: Record<Tone, string> = {
    good: "text-success-text",
    warn: "text-warning-text",
    bad: "text-destructive-text",
    quiet: "text-text-secondary",
}

export const toneText = (tone: Tone) => TEXT[tone]
