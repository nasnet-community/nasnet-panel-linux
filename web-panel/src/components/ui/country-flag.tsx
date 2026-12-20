import { useEffect, useState } from "react"
import { cn } from "@/lib/utils"
import i18n from "@/i18n"

// One small SVG per country, each its own lazy chunk, fetched only for the
// flag on screen. Emoji flags would be lighter but Windows renders them as
// two letters.
const flagLoaders = import.meta.glob("/node_modules/country-flag-icons/3x2/*.svg", {
    query: "?url",
    import: "default",
}) as Record<string, () => Promise<string>>

const loaderByCode: Record<string, () => Promise<string>> = {}
for (const [path, load] of Object.entries(flagLoaders)) {
    loaderByCode[path.slice(path.lastIndexOf("/") + 1, -4)] = load
}

/** Every two-letter code there's a flag for, by name. */
export function countryCodes(): string[] {
    return Object.keys(loaderByCode)
        .filter(c => /^[A-Z]{2}$/.test(c) && countryName(c) !== c)
        .sort((a, b) => countryName(a).localeCompare(countryName(b)))
}

const regionNames = new Map<string, Intl.DisplayNames>()
/** "IR" → "Iran"; falls back to the code. */
export function countryName(code: string): string {
    try {
        const lang = i18n.resolvedLanguage === "fa" ? "fa" : "en"
        let names = regionNames.get(lang)
        if (!names) {
            names = new Intl.DisplayNames([lang], { type: "region" })
            regionNames.set(lang, names)
        }
        return names.of(code.toUpperCase()) ?? code
    } catch {
        return code
    }
}

export function CountryFlag({ code, className }: { code?: string; className?: string }) {
    const upper = code?.toUpperCase()
    const [url, setUrl] = useState<string | null>(null)

    useEffect(() => {
        setUrl(null)
        const load = upper ? loaderByCode[upper] : undefined
        if (!load) return
        let alive = true
        load().then(u => { if (alive) setUrl(u) }).catch(() => {})
        return () => { alive = false }
    }, [upper])

    if (!upper || !loaderByCode[upper]) return null
    return url ? (
        <img
            src={url}
            alt={i18n.t("common:flagOf", { country: countryName(upper) })}
            className={cn("h-3.5 w-5 shrink-0 rounded-[2px] object-cover ring-1 ring-white/10", className)}
        />
    ) : (
        <span className={cn("inline-block h-3.5 w-5 shrink-0 rounded-[2px] bg-muted", className)} aria-hidden />
    )
}
