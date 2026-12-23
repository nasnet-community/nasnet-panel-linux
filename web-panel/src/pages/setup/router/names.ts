import i18n from "@/i18n"
import { intlLocale } from "@/i18n/format"

export type Joining = "and" | "or"

/** A Latin name or an address turns a right-to-left sentence around, unless it is set apart. */
export function apart(text: string): string {
    if (i18n.dir() !== "rtl") return text
    return `${/\p{Script=Arabic}/u.test(text) ? "\u2067" : "\u2066"}${text}\u2069`
}

export const listFormat = (kind: Joining) =>
    new Intl.ListFormat(intlLocale(), { type: kind === "and" ? "conjunction" : "disjunction" })

/** "enp3s0 and enp4s0", in words of the language in use. */
export const joinNames = (names: string[], kind: Joining = "and") => listFormat(kind).format(names.map(apart))
