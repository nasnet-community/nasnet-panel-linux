import i18n, { resources } from "@/i18n"
import { isFarsi } from "@/i18n/format"
import { ltr, rtl } from "@/lib/net-format"

const straight = (text: string) => text.replace(/[‘’]/g, "'").trim()

// The English texts are the panel's own sentences, so they are the patterns too.
function pattern(text: string): RegExp {
    const seen = new Set<string>()
    const parts = straight(text).replace(/\.$/, "").split(/\{\{(\w+)\}\}/)
    const source = parts.map((part, i) => {
        if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        if (seen.has(part)) return `\\k<${part}>`
        seen.add(part)
        return `(?<${part}>${part === "n" ? "[\\d-]+" : ".+?"})`
    }).join("")
    return new RegExp(`^${source}${text.endsWith(".") ? "\\.?" : ""}$`, "i")
}

// Most words first: a loose one would take the sentences of the others.
const SENTENCES = Object.entries(resources.en.says)
    .map(([key, text]) => ({ key: key as keyof typeof resources.en.says, words: text.replace(/\{\{\w+\}\}/g, "").length, like: pattern(text) }))
    .sort((a, b) => b.words - a.words)

/** The panel answers in English. This is the same in the reader's language, or as it came if it's new. */
export function panelSays(message: string): string {
    if (!isFarsi()) return message
    const said = turned(message)
    return said === message ? message : rtl(said)
}

function turned(message: string): string {
    const text = straight(message)
    for (const { key, like } of SENTENCES) {
        const found = like.exec(text)
        if (!found) continue
        const names: Record<string, string> = {}
        // A word stays as it was typed.
        for (const [name, value] of Object.entries(found.groups ?? {})) names[name] = name === "word" ? ltr(value) : inside(value)
        return i18n.t(`says:${key}`, names)
    }
    return message
}

/** What the panel asks to run by hand, without the sentence around it. */
export const commandIn = (message = "") => /\bsudo .+$/.exec(message)?.[0]

/** A sentence can hold another one, or a name that has to keep its own direction. */
function inside(value: string): string {
    const said = turned(value)
    return said !== value || /[\u0600-\u06ff]|^\d+$/.test(value) ? said : ltr(value)
}
