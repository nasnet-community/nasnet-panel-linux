import { createElement } from "react"
import { Camera, Gamepad2, HardDrive, Laptop, Monitor, MonitorSmartphone, Printer, Smartphone, Tablet, Tv, type LucideIcon } from "lucide-react"

// The first word that fits wins, so the narrow ones come first.
const KINDS: [RegExp, LucideIcon][] = [
    [/\b(tv|television|bravia|roku|chromecast|webos|shield)\b|تلویزیون/, Tv],
    [/laptop|notebook|macbook|thinkpad|لپ ?تاپ/, Laptop],
    [/tablet|\bipad\b|\btab\b|تبلت/, Tablet],
    [/phone|\bpixel\b|galaxy|redmi|xiaomi|huawei|oneplus|android|گوشی|موبایل/, Smartphone],
    [/\bnas\b|synology|qnap|truenas/, HardDrive],
    [/print|چاپگر|پرینتر/, Printer],
    [/camera|\bcam\b|دوربین/, Camera],
    [/xbox|playstation|\bps[345]\b|nintendo|\bgame/, Gamepad2],
    [/\bpc\b|desktop|computer|\bimac\b|workstation|کامپیوتر/, Monitor],
]

/** A picture guessed from the name. Wrong guesses cost nothing, so the name always stands next to it. */
export function DeviceIcon({ names }: { names: string[] }) {
    // what somebody typed says more than what the device calls itself
    const icon = names.map((name) => KINDS.find(([words]) => words.test(name.toLowerCase()))?.[1]).find(Boolean) ?? MonitorSmartphone
    return <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-3">{createElement(icon, { "aria-hidden": true, className: "size-4" })}</span>
}
