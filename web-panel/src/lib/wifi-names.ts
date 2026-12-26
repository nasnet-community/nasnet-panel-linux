// Names and passwords for a Wi-Fi, for the wizard and the WIFI tab alike.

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

const ON_2G = "-2.4G"
const ON_5G = "-5G"

/** A name for each band, made from the one somebody chose. */
export const splitName = (name: string): [string, string] => [name.trim() + ON_2G, name.trim() + ON_5G]

/** The name two such names were made from, or null when they weren't. */
export function joinedName(on2g: string, on5g: string): string | null {
    const name = on2g.endsWith(ON_2G) ? on2g.slice(0, -ON_2G.length) : ""
    return name && on5g === name + ON_5G ? name : null
}
