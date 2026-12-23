const CHAR = 6.6
const TIGHT_CHAR = 6.1

/** Cuts what every name has in common, but never into a number: enp10s0 and enp11s0 become 10s0 and 11s0. */
export function shortNames(names: string[]): string[] {
    if (names.length < 2) return names
    let cut = 0
    while (names.every((n) => cut < n.length - 1 && n[cut] === names[0][cut])) cut++
    while (cut > 0 && /\d/.test(names[0][cut - 1])) cut--
    const rest = names.map((n) => n.slice(cut))
    // a lone number says too little, so its letters stay: f0, not 0
    if (rest.some((n) => /^\d+$/.test(n))) {
        while (cut > 0 && /[a-z]/i.test(names[0][cut - 1])) cut--
        return names.map((n) => n.slice(cut))
    }
    return rest
}

/** enp1s0f0 to enp2s0f3 differ in their first and last number only: 1…f0 to 2…f3. */
function skipSame(names: string[]): string[] {
    const parts = names.map((n) => n.match(/[a-z]*\d+|[^\d]+$/gi) ?? [n])
    if (parts.some((p) => p.length !== parts[0].length)) return names
    const same = parts[0].map((v, i) => parts.every((p) => p[i] === v))
    return parts.map((p) => p.map((v, i) => (same[i] ? "…" : v)).join("").replace(/…+/g, "…"))
}

const middle = (name: string, chars: number) => {
    if (name.length <= chars) return name
    const tail = Math.max(1, Math.floor((chars - 1) / 2))
    return `${name.slice(0, Math.max(1, chars - 1 - tail))}…${name.slice(-tail)}`
}

/** A text that stays inside its room, with its end cut off when it has to be. */
export function fitText(text: string, room: number): { text: string; tight: boolean; width: number } {
    if (text.length * CHAR <= room) return { text, tight: false, width: text.length * CHAR }
    const chars = Math.max(2, Math.floor(room / TIGHT_CHAR))
    const cut = text.length <= chars ? text : `${text.slice(0, chars - 1)}…`
    return { text: cut, tight: true, width: cut.length * TIGHT_CHAR }
}

/** Port names that fit next to each other, whole when there is room. */
export function portNames(names: string[], gap: number): { names: string[]; tight: boolean } {
    const longest = (list: string[]) => Math.max(0, ...list.map((n) => n.length))
    if (longest(names) * CHAR <= gap - 5 && gap >= 46) return { names, tight: false }
    if (longest(names) * TIGHT_CHAR <= gap - 5) return { names, tight: true }
    let short = shortNames(names)
    if (names.length > 1 && longest(short) * TIGHT_CHAR > gap - 5) short = skipSame(short)
    const tight = longest(short) * CHAR > gap - 5
    return { names: short.map((n) => middle(n, Math.floor((gap - 5) / TIGHT_CHAR))), tight }
}
