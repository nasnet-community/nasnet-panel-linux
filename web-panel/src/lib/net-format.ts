import i18n from "@/i18n"

/** Keeps "2.9 GB" the right way round inside Persian text. */
export const ltr = (text: string) => (i18n.dir() === "rtl" ? `\u2066${text}\u2069` : text)

/** A Persian sentence that starts with "eth0" or "VPN" would run left to right where the browser picks by itself. */
export const rtl = (text: string) => (i18n.dir() === "rtl" && /^[^\u0600-\u06ff]*[A-Za-z]/.test(text) ? `\u200f${text}` : text)

/** A Persian keyboard types other digits. */
export const latin = (text: string) => text.replace(/[۰-۹٠-٩]/g, (digit) => String(digit.charCodeAt(0) & 15))

const SIZES: [string, number][] = [["TB", 1024 ** 4], ["GB", 1024 ** 3], ["MB", 1024 ** 2], ["KB", 1024]]

/** An amount of traffic, "21.3 GB". */
export function sizeText(bytes: number): string {
    // only GB and TB have tenths, so MB start at a whole one
    const [name, of] = SIZES.find(([, size]) => bytes >= (size >= 1024 ** 3 ? 0.1 : 1000 / 1024) * size) ?? ["KB", 1024]
    const v = Math.max(0, bytes) / of
    return ltr(`${v < 99.95 && of >= 1024 ** 3 ? v.toFixed(1) : Math.max(bytes > 0 ? 1 : 0, Math.round(v))} ${name}`)
}

const UNITS: [string, number][] = [["Gb/s", 1e9], ["Mb/s", 1e6], ["kb/s", 1e3]]
// Below this a device only says it is still there.
const QUIET_BPS = 10_000

/** Bits per second, "18.2 Mb/s". Null when next to nothing moves. */
export function rateText(bps: number): string | null {
    if (bps < QUIET_BPS) return null
    const [name, of] = UNITS.find(([, size]) => bps >= 0.1 * size)!
    const v = bps / of
    return ltr(`${v < 99.95 && of > 1e3 ? v.toFixed(1) : Math.round(v)} ${name}`)
}
