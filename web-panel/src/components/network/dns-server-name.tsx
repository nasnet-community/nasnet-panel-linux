import { useTranslation } from "react-i18next"
import { VPN_SERVER, kindOfServer, providerOf } from "@/lib/dns-servers"
import type { DNSGroup, DNSProvider } from "@/lib/types/home-dns"

interface Props {
    spec: string
    group: DNSGroup
    providers: DNSProvider[]
    /** The VPN or line it belongs to. */
    via?: string
}

/** Who runs a server, with its address and how it is asked below. */
export function DnsServerName({ spec, group, providers, via }: Props) {
    const { t } = useTranslation("dns")
    const provider = providerOf(spec, group, providers)
    const kind = t(`kind.${kindOfServer(spec)}`)
    const name = spec === VPN_SERVER ? t("vpnOwn") : provider?.name
    return (
        <span className="min-w-0">
            <span className="block font-medium [overflow-wrap:anywhere]"><bdi className={name ? undefined : "font-mono text-sm"}>{name ?? spec}</bdi></span>
            <span className="block text-sm text-text-secondary">
                {name && spec !== VPN_SERVER && <span className="me-2 font-mono text-xs [overflow-wrap:anywhere]"><bdi dir="ltr">{spec.replace(/^\w+:\/\//, "").replace(/\/.*/, "")}</bdi></span>}
                {/* Its own line when it doesn't fit, so no word breaks. */}
                <span className="inline-block">{spec === VPN_SERVER ? t("vpnOwnHint") : via ? t("kindVia", { kind, via }) : kind}</span>
            </span>
        </span>
    )
}
