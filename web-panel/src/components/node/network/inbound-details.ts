import i18n from "@/i18n"
import type { Inbound } from "@/lib/types"
import type { InboundDetail } from "./desktop-inbound-row"

// The handful of fields that actually identify a listener. Order matters: the
// first one rides in the row, the rest wait in the panel's Details tab.
export function buildInboundDetails(inbound: Inbound): InboundDetail[] {
    const details: InboundDetail[] = []
    if (inbound.security === "tls" && inbound.tls_settings?.serverName) {
        details.push({ label: "SNI", value: inbound.tls_settings.serverName })
    }
    if (inbound.security === "reality" && inbound.reality_settings?.serverNames?.[0]) {
        details.push({ label: "SNI", value: inbound.reality_settings.serverNames[0] })
    }
    if (inbound.transport_settings?.path) {
        details.push({ label: i18n.t("nodeNet:details.path"), value: inbound.transport_settings.path })
    }
    if (inbound.transport_settings?.host) {
        details.push({ label: i18n.t("nodeNet:details.host"), value: inbound.transport_settings.host })
    }
    if (inbound.transport_settings?.serviceName) {
        details.push({ label: i18n.t("nodeNet:details.service"), value: inbound.transport_settings.serviceName })
    }
    return details
}
