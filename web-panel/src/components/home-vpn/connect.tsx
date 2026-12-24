import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { QRCodeSVG } from "qrcode.react"
import { cn } from "@nasnet-community/ui"
import type { ClientApp } from "@/lib/client-apps"

// What both wizards and the VPN server tab show somebody who wants to connect.

interface QrProps {
    value: string
    label: string
    size: number
}

function QrCode({ value, label, size }: QrProps) {
    return <QRCodeSVG value={value} size={size} level="L" bgColor="#ffffff" fgColor="#0f172a" role="img" aria-label={label} />
}

interface QrCardProps extends QrProps {
    /** Takes all the room it has, as in a drawing. */
    fill?: boolean
}

/** The code on white, in dark mode too. */
export function QrCard({ fill, ...code }: QrCardProps) {
    return (
        <div className={cn("bg-white", fill ? "flex size-full items-center justify-center rounded-[20px] border-[1.5px] border-border-strong shadow-md" : "w-fit rounded-xl border border-border p-4")}>
            <QrCode {...code} />
        </div>
    )
}

export function AppLinks({ apps }: { apps: ClientApp[] }) {
    const { t } = useTranslation("setupServer")
    return apps.map((app, i) => (
        <span key={app.name}>
            {i ? ` ${t("scan.or")} ` : null}
            <a
                href={app.url}
                target="_blank"
                rel="noreferrer"
                className="rounded-sm font-medium text-foreground underline decoration-border-strong underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
                <bdi>{app.name}</bdi>
            </a>
        </span>
    ))
}

/** One row of an `ol`. */
export function NumberedStep({ n, title, children }: { n: number; title: string; children: ReactNode }) {
    return (
        <li className="grid grid-cols-[20px_minmax(0,1fr)] gap-x-2 border-border-subtle py-3.5 first:pt-0 not-first:border-t">
            <span aria-hidden className="text-base leading-5 text-muted-foreground tabular-nums">{n}</span>
            <div>
                <p className="text-base leading-5 font-semibold">{title}</p>
                {children}
            </div>
        </li>
    )
}
