import { validateWAN } from "@/lib/wan-config"
import type { WANConfig } from "@/lib/types/network"

// What the router would refuse anyway, said while someone types.

export interface Net {
    base: number
    bits: number
}

export function ipNumber(text: string): number | null {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return null
    const parts = text.split(".").map(Number)
    if (parts.some((n) => n > 255)) return null
    return parts.reduce((sum, n) => sum * 256 + n, 0)
}

export const ipText = (n: number) => [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join(".")

const maskOf = (bits: number) => (bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0)

/** 255.255.255.0, /24 and 24 all mean the same. */
export function maskBits(text: string): number | null {
    const short = /^\/?(\d{1,2})$/.exec(text.trim())
    if (short) return Number(short[1]) >= 1 && Number(short[1]) <= 32 ? Number(short[1]) : null
    const mask = ipNumber(text.trim())
    if (mask === null) return null
    const bits = mask.toString(2).replace(/0+$/, "").length
    return bits >= 1 && maskOf(bits) === mask ? bits : null
}

export function netOf(address: string, bits: number): Net | null {
    const ip = ipNumber(address)
    return ip === null ? null : { base: (ip & maskOf(bits)) >>> 0, bits }
}

export function overlap(a: Net, b: Net): boolean {
    const mask = maskOf(Math.min(a.bits, b.bits))
    return (a.base & mask) >>> 0 === (b.base & mask) >>> 0
}

/** A network the way people say it: 192.168.1.x */
export function netText({ base, bits }: Net): string {
    return bits === 24 ? ipText(base).replace(/\d+$/, "x") : `${ipText(base)}/${bits}`
}

// ── A line's address by hand ─────────────────────────────────────────────

export interface ByHand {
    address: string
    mask: string
    gateway: string
    dns: string
}

export type ByHandField = keyof ByHand

export interface FieldProblem {
    /** Nothing typed yet, so there is nothing to mark red. */
    empty?: boolean
    text?: string
    /** The gateway is outside the network: what it has to start with. */
    startsWith?: string
}

const servers = (dns: string) => dns.split(/[\s,]+/).filter(Boolean)

export function byHandConfig(b: ByHand, base: WANConfig | undefined, throughVPN: boolean): WANConfig {
    const dns = servers(b.dns)
    return {
        ...base,
        method: "static",
        static_address: `${b.address.trim()}/${maskBits(b.mask) ?? ""}`,
        static_gateway: b.gateway.trim(),
        gateway_on_link: base?.gateway_on_link ?? false,
        dns_mode: throughVPN ? "vpn" : dns.length > 0 ? "custom" : "default",
        dns_servers: throughVPN ? [] : dns,
    }
}

/** What is wrong with the address, field by field, in the order of the form. */
export function byHandProblems(b: ByHand, base?: WANConfig): Partial<Record<ByHandField, FieldProblem>> {
    const found: Partial<Record<ByHandField, FieldProblem>> = {}
    const errors = validateWAN(byHandConfig(b, base, false))
    if (!b.address.trim()) found.address = { empty: true }
    else if (errors.address) found.address = { text: errors.address }
    if (!b.mask.trim()) found.mask = { empty: true }
    else if (errors.prefix) found.mask = { text: errors.prefix }

    const bits = maskBits(b.mask)
    const own = bits === null ? null : netOf(b.address.trim(), bits)
    const gateway = bits === null ? null : netOf(b.gateway.trim(), bits)
    if (!b.gateway.trim()) found.gateway = { empty: true }
    else if (own && gateway && own.base !== gateway.base && !base?.gateway_on_link && bits !== null && bits >= 8) {
        found.gateway = { startsWith: `${ipText(own.base).split(".").slice(0, Math.floor(bits / 8)).join(".")}.` }
    } else if (errors.gateway) found.gateway = { text: errors.gateway }

    const dns = errors.dns1 ?? errors.dns2
    if (dns) found.dns = { text: dns }
    return found
}

// ── The home network ─────────────────────────────────────────────────────

export interface HomeAddress {
    address: string
    bits: number
}

export type HomeProblem = "format" | "size" | "device" | "private" | "taken"

export function readHome(text: string): HomeAddress | null {
    const [address, size = "24", ...rest] = text.trim().split("/")
    const bits = Number(size)
    if (rest.length > 0 || ipNumber(address) === null || !/^\d{1,2}$/.test(size) || bits > 32) return null
    return { address, bits }
}

const PRIVATE: Net[] = [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16]].map(
    ([ip, bits]) => ({ base: ipNumber(ip as string)!, bits: bits as number }),
)

export function homeProblem(text: string): Exclude<HomeProblem, "taken"> | null {
    const home = readHome(text)
    if (!home) return "format"
    if (home.bits < 8 || home.bits > 29) return "size"
    const ip = ipNumber(home.address)!
    const { base } = netOf(home.address, home.bits)!
    if (ip === base || ip === (base | ~maskOf(home.bits)) >>> 0) return "device"
    return PRIVATE.some((net) => overlap(net, { base: ip, bits: 32 })) ? null : "private"
}

/** A home could sit in this network. Starlink's own addresses never collide with one. */
export const isHomeNet = (net: Net) => PRIVATE.some((p) => overlap(p, net))

/** .100 to .200 where there is room, never the router itself. The router does the same. */
export function leases({ address, bits }: HomeAddress): [string, string] {
    const self = ipNumber(address)!
    const { base } = netOf(address, bits)!
    const last = (base | ~maskOf(bits)) >>> 0
    let low = base + 100
    let high = base + 200
    if (high >= last) [low, high] = [base + 1, last - 1]
    if (self >= low && self <= high) {
        if (self - low > high - self) high = self - 1
        else low = self + 1
    }
    return [ipText(low), ipText(high)]
}

// ── The home Wi-Fi ───────────────────────────────────────────────────────

// The router's own rules, internal/network/domain/wifi_name.go. Longest first, so
// the message names the word people see. Inside "Mustard", "Nasrin" or "Miranda" they mean nothing.
const REFUSED = [
    { word: /starlink/iu, line: true },
    { word: /(?<!\p{L})star(?!\p{L})/iu, line: true },
    { word: /nasnet/iu, line: false },
    { word: /(?<!\p{L})nas(?!\p{L})/iu, line: false },
    { word: /vpn/iu, line: false },
    { word: /(?<!\p{L})iran/iu, line: false },
]

/** The part of a name everyone nearby could draw conclusions from. A name in `have` is on the air already. */
export function refusedWord(name: string, have: string[] = []): { typed: string; line: boolean } | null {
    if (have.some((h) => h.trim() === name.trim())) return null
    for (const { word, line } of REFUSED) {
        const typed = word.exec(name)?.[0]
        if (typed) return { typed, line }
    }
    return null
}

/** The same name without the refused part, "" when nothing is left of it. */
export function betterName(name: string): string {
    let rest = name
    while (refusedWord(rest)) rest = rest.replace(REFUSED.find(({ word }) => word.test(rest))!.word, "")
    rest = rest.replace(/^[\s\-_.,]+|[\s\-_.,]+$/g, "").replace(/\s{2,}/g, " ")
    return rest.length >= 2 ? rest : ""
}

/** A Wi-Fi name holds 32 bytes, so fewer letters in Persian than in English. */
export const nameTooLong = (name: string) => new Blob([name.trim()]).size > 32

export const goodPassword = (text: string) => /^[\x20-\x7e]{8,63}$/.test(text) || /^[0-9a-fA-F]{64}$/.test(text)

const HARD = "bdfghjkmnprstvz"
const SOFT = "aeiou"

function random(below: number): number {
    const n = new Uint32Array(1)
    crypto.getRandomValues(n)
    return n[0] % below
}

const KINDS = [
    "Amber", "Blue", "Bright", "Calm", "Cedar", "Coral", "Cozy", "Gentle", "Golden", "Green", "Happy", "Ivory",
    "Lemon", "Little", "Maple", "Mellow", "Misty", "Olive", "Quiet", "Silver", "Snowy", "Sunny", "Velvet", "Violet",
]
const THINGS = [
    "Balcony", "Breeze", "Bridge", "Brook", "Cloud", "Cottage", "Forest", "Garden", "Harbor", "Hill", "Island", "Lake",
    "Lantern", "Meadow", "Moon", "Orchard", "Pebble", "Pine", "River", "Sparrow", "Terrace", "Valley", "Willow", "Window",
]

/** A name for the home Wi-Fi that says nothing about the home. */
export const newName = () => `${KINDS[random(KINDS.length)]} ${THINGS[random(THINGS.length)]}`

const MOODS = [
    "Brave", "Bright", "Calm", "Cheerful", "Clever", "Gentle", "Golden", "Happy", "Jolly", "Kind",
    "Little", "Lucky", "Merry", "Quick", "Quiet", "Silver", "Sunny", "Swift",
]
// No owl, fox or donkey: in Persian those are bad luck or an insult.
const ANIMALS = [
    "Deer", "Dolphin", "Eagle", "Falcon", "Gazelle", "Koala", "Lion", "Otter", "Panda", "Penguin",
    "Robin", "Seal", "Sparrow", "Squirrel", "Swallow", "Swan", "Tiger", "Turtle",
]

/** A nickname for whoever connects first, until somebody types a real one. */
export const newNickname = () => `${MOODS[random(MOODS.length)]} ${ANIMALS[random(ANIMALS.length)]}`

/** Two made-up words and a number: easy to read out loud, too many to guess. */
export function newPassword(): string {
    const word = () => Array.from({ length: 4 }, () => HARD[random(HARD.length)] + SOFT[random(SOFT.length)]).join("")
    return `${word()}-${word()}-${10 + random(90)}`
}
