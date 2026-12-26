import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Rows } from "@/components/motion"
import { DnsServerName } from "@/components/network/dns-server-name"
import { DnsServersDialog } from "@/components/network/dns-servers-dialog"
import { Section, Status, TextAction } from "@/components/router/parts"
import { portTitle } from "@/lib/router-ports"
import type { DNSGroup, DNSServerState, DNSStatus, DNSView } from "@/lib/types/home-dns"
import type { NetworkInterfaceView } from "@/lib/types/network"

interface Props {
    view: DNSView
    /** Undefined until the first look is done. */
    status?: DNSStatus
    interfaces: NetworkInterfaceView[]
}

/** Who answers for foreign and for domestic names, in the order they are asked. */
export function DnsServersCard({ view, status, interfaces }: Props) {
    const { t } = useTranslation("dns")
    const [open, setOpen] = useState<DNSGroup | null>(null)
    return (
        <Section title={t("servers.title")} lead={t("servers.lead")}>
            <div className="grid gap-x-12 gap-y-6 pt-2 md:grid-cols-2">
                {(["foreign", "domestic"] as const).map((group) => (
                    <Group key={group} group={group} view={view} states={status?.[group]} interfaces={interfaces} onChange={() => setOpen(group)} />
                ))}
            </div>
            {open && <DnsServersDialog group={open} view={view} onClose={() => setOpen(null)} />}
        </Section>
    )
}

interface GroupProps {
    group: DNSGroup
    view: DNSView
    states?: DNSServerState[]
    interfaces: NetworkInterfaceView[]
    onChange: () => void
}

function Group({ group, view, states, interfaces, onChange }: GroupProps) {
    const { t } = useTranslation("dns")
    const family = group === "foreign" && view.family
    const chosen = family ? view.family_servers : view[group]
    const auto = chosen.length === 0
    // Before the first look there is a list, but nothing to say about it.
    const rows: (DNSServerState & { fresh?: boolean })[] = states ?? (auto ? view.auto[group] : chosen.map((id) => ({ id, up: false, in_use: false, ms: 0, fresh: true })))
    const unknown = !states
    const automatic = rows.length === 0 ? "automatic" : view.auto_ordered?.[group] ? `servers.autoOrdered.${group}` : `servers.auto.${group}`
    const says = family ? "servers.family" : auto ? automatic : "servers.chosen"
    const via = (s: DNSServerState) => {
        const line = s.if_name && interfaces.find((i) => i.if_name === s.if_name)
        return line ? portTitle(line) : group === "foreign" ? s.line : undefined
    }
    return (
        <div>
            <div className="flex items-baseline justify-between gap-4">
                <h3 className="text-sm font-semibold">{t(`group.${group}`)}</h3>
                <TextAction aria-label={t("servers.changeOf", { group: t(`group.${group}`) })} onClick={onChange}>{t("change")}</TextAction>
            </div>
            <p className="text-sm text-text-secondary">{t(says)}</p>
            {rows.length === 0
                ? <p className="mt-2 border-y border-border-subtle py-4 text-sm text-text-secondary">{t(`servers.none.${group}`)}</p>
                : (
                    <Rows as="ol" on={rows.map((s) => s.id + s.if_name).join()} className="mt-2 divide-y divide-border-subtle border-y border-border-subtle">
                        {rows.map((s, i) => (
                            <li key={s.id + (s.if_name ?? "")} className="flex min-h-16 items-center gap-4 py-2.5">
                                <span className="w-4 shrink-0 text-sm text-text-secondary tabular-nums">{i + 1}</span>
                                <span className="min-w-0 flex-1"><DnsServerName spec={s.id} group={group} providers={view.providers} via={via(s)} /></span>
                                {!unknown && <Live state={s} />}
                            </li>
                        ))}
                    </Rows>
                )}
        </div>
    )
}

function Live({ state: s }: { state: DNSServerState }) {
    const { t } = useTranslation("dns")
    const word = s.up ? t(s.in_use ? "state.inUse" : "state.ready") : t(`why.${s.why || "silent"}`, { defaultValue: t("why.silent") })
    return (
        <div className="shrink-0 text-end">
            <Status tone={s.up ? "ok" : "down"} word={word} />
            {s.up && <p className="text-sm text-text-secondary tabular-nums"><bdi dir="ltr">{t("ms", { ms: s.ms })}</bdi></p>}
        </div>
    )
}
