import { useState } from "react"
import { Copy, Check, QrCode, Link as LinkIcon, Server, Gauge, Send } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { toast } from "@/lib/toast"
import { copyToClipboard } from "@/lib/utils"
import { QRDialog } from "./qr-dialog"
import { useTranslation } from "react-i18next"

interface CoreConfigCardProps {
    /** "ssh" | "mtproto" */
    protocol: string
    /** Link URIs, one per line. */
    content: string
    /** Node label (one card per tunnel). */
    nodeName?: string
    /** Per-tunnel consumed-traffic display (e.g. "4.2 GB"). */
    dataUsedDisplay?: string
}

const TITLED = new Set(["ssh", "mtproto"])

interface SshFields {
    host: string
    port: string
    username: string
    password: string
}

/** Reads ssh://base64url(user:password)@host:port#label into its fields. */
function parseSshLink(link: string): SshFields | null {
    const m = /^ssh:\/\/([^@]+)@(\[[^\]]+\]|[^:/#]+):(\d+)/.exec(link)
    if (!m) return null
    try {
        const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/")
        const creds = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4))
        const i = creds.indexOf(":")
        if (i < 0) return null
        return { host: m[2].replace(/^\[|\]$/g, ""), port: m[3], username: creds.slice(0, i), password: creds.slice(i + 1) }
    } catch {
        return null
    }
}

/**
 * One SSH or MTProto tunnel on the public sub panel. SSH also lists the
 * connection fields, since many SSH-tunnel apps take them one by one; MTProto
 * links open straight in Telegram.
 */
export function CoreConfigCard({ protocol, content, nodeName, dataUsedDisplay }: CoreConfigCardProps) {
    const { t } = useTranslation("customer")
    const [copied, setCopied] = useState<string | null>(null)
    const [qrValue, setQrValue] = useState<string | null>(null)

    const copy = async (text: string, key: string, msg = t("core.copied")) => {
        try {
            if (!(await copyToClipboard(text))) throw new Error("copy failed")
        } catch {
            toast.error(t("core.copyFailed"))
            return
        }
        setCopied(key)
        setTimeout(() => setCopied((c) => (c === key ? null : c)), 1500)
        toast.success(msg)
    }

    const links = content.split("\n").map((s) => s.trim()).filter(Boolean)
    const ssh = protocol === "ssh" && links[0] ? parseSshLink(links[0]) : null
    const copyIcon = (key: string) =>
        copied === key ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />

    return (
        <Card className="border-border/50 bg-card py-0 gap-0">
            <CardContent className="p-3.5 sm:p-4 md:p-5 space-y-3">
                <div className="flex items-center gap-2">
                    <LinkIcon className="w-4 h-4 text-primary" />
                    <h2 className="text-sm font-medium text-muted-foreground">
                        {TITLED.has(protocol) ? t(`core.title.${protocol}`) : protocol}
                    </h2>
                    {nodeName && (
                        <span className="flex items-center gap-1 text-xs text-muted-foreground">
                            <Server className="w-3 h-3" />
                            <span dir="auto">{nodeName}</span>
                        </span>
                    )}
                    <Badge variant="outline" className="ms-auto text-xs">
                        {links.length > 1 ? t("core.links", { count: links.length }) : t("core.link")}
                    </Badge>
                </div>

                {dataUsedDisplay && (
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Gauge className="w-3.5 h-3.5" />
                        <span>{t("stats.used")}</span>
                        <span className="ms-auto font-medium tabular-nums text-foreground">{dataUsedDisplay}</span>
                    </div>
                )}

                {links.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                        {t("core.noConfig")}
                    </p>
                ) : (
                    <>
                        {ssh && (
                            <dl className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-md border bg-muted/40 px-3 py-1.5 text-xs">
                                {(
                                    [
                                        ["host", ssh.host],
                                        ["port", ssh.port],
                                        ["username", ssh.username],
                                        ["password", ssh.password],
                                    ] as const
                                ).map(([field, value]) => {
                                    const label = t(`core.ssh.${field}`)
                                    return (
                                    <div key={field} className="contents">
                                        <dt className="text-muted-foreground">{label}</dt>
                                        <dd className="truncate font-mono" dir="ltr">{value}</dd>
                                        <Button
                                            size="icon"
                                            variant="ghost"
                                            className="size-9 shrink-0"
                                            onClick={() => copy(value, field, t("core.fieldCopied", { field: label }))}
                                            aria-label={t("core.copyField", { field: label.toLowerCase() })}
                                        >
                                            {copyIcon(field)}
                                        </Button>
                                    </div>
                                    )
                                })}
                            </dl>
                        )}
                        <div className="space-y-2">
                            {links.map((link, i) => (
                                <div key={i} className="flex items-center gap-2 rounded-md border bg-muted/40 p-2">
                                    <span className="flex-1 truncate font-mono text-xs" dir="ltr">{link}</span>
                                    {link.startsWith("tg://") && (
                                        <Button asChild size="icon" variant="ghost" className="size-11 shrink-0">
                                            <a href={link} aria-label={t("core.openTelegram")}>
                                                <Send className="w-3.5 h-3.5" />
                                            </a>
                                        </Button>
                                    )}
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        className="size-11 shrink-0"
                                        onClick={() => copy(link, `l${i}`, t("core.linkCopied"))}
                                        aria-label={t("core.copyLink")}
                                    >
                                        {copyIcon(`l${i}`)}
                                    </Button>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        className="size-11 shrink-0"
                                        onClick={() => setQrValue(link)}
                                        aria-label={t("core.showQr")}
                                    >
                                        <QrCode className="w-3.5 h-3.5" />
                                    </Button>
                                </div>
                            ))}
                        </div>
                    </>
                )}
            </CardContent>
            <QRDialog
                open={qrValue !== null}
                onOpenChange={(o) => !o && setQrValue(null)}
                value={qrValue || ""}
                title={protocol === "mtproto" ? t("core.title.mtproto") : t("core.title.ssh")}
                description={
                    protocol === "mtproto"
                        ? t("core.qrMtproto")
                        : t("core.qrSsh")
                }
            />
        </Card>
    )
}
