import { cn } from "@nasnet-community/ui"

export const textLink = cn(
    "relative tap cursor-pointer rounded-sm text-start text-sm font-medium text-foreground underline decoration-border-strong underline-offset-4 outline-none",
    "hover:decoration-current focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50",
    "max-md:inline-flex max-md:min-h-11 max-md:items-center",
)

/** A link inside a sentence, as large as the words around it. */
export const inText = cn(textLink, "inline text-[length:inherit] max-md:inline max-md:min-h-0")
