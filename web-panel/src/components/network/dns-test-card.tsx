import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Reveal } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DnsServerName } from "@/components/network/dns-server-name"
import { Section, Status } from "@/components/router/parts"
import { panelSays } from "@/lib/panel-says"
import { useTestDNS } from "@/lib/queries/use-dns"
import type { DNSProvider, DNSReply } from "@/lib/types/home-dns"

// Shown for a moment, never kept by the router.
const SHOWN = 4

/** Asks one name the way a device at home does, and at every server. */
export function DnsTestCard({ providers }: { providers: DNSProvider[] }) {
    const { t } = useTranslation("dns")
    const test = useTestDNS()
    const [name, setName] = useState("")
    const result = test.data
    const submit = () => { if (name.trim()) test.mutate(name.trim()) }
    return (
        <Section title={t("test.title")} lead={t("test.lead")}>
            <form noValidate className="flex gap-2 pt-1" onSubmit={(e) => { e.preventDefault(); submit() }}>
                <Input
                    dir="ltr"
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    aria-label={t("test.name")}
                    className="h-11 font-mono"
                    placeholder="example.com"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                />
                <Button type="submit" className="h-11" disabled={!name.trim()} loading={test.isPending}>{t("test.go")}</Button>
            </form>
            {test.isError && <p role="alert" className="mt-3 text-sm text-destructive-text">{panelSays(test.error.message)}</p>}
            <Reveal open={!!result && !test.isPending}>
                {result && (
                    <div className="mt-4 space-y-4" role="status">
                        <div>
                            <p className="text-sm text-text-secondary">{t("test.device", { name: result.name })}</p>
                            <Answer reply={result.home} blocked={result.blocked} />
                        </div>
                        {(result.own || result.blocked)
                            ? <p className="text-sm text-text-secondary">{t(result.own ? "test.own" : "test.blocked")}</p>
                            : result.servers.length > 0 && (
                                <div>
                                    <p className="text-sm text-text-secondary">{t(`test.asked.${result.group}`)}</p>
                                    <ul className="mt-1 divide-y divide-border-subtle border-y border-border-subtle">
                                        {result.servers.map((s) => (
                                            <li key={s.id + (s.if_name ?? "")} className="flex items-center justify-between gap-4 py-2.5">
                                                <DnsServerName spec={s.id} group={result.group} providers={providers} via={result.group === "foreign" ? s.line : undefined} />
                                                <span className="shrink-0 text-end"><Answer reply={s.reply} short /></span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                    </div>
                )}
            </Reveal>
        </Section>
    )
}

function Answer({ reply, blocked, short }: { reply: DNSReply; blocked?: boolean; short?: boolean }) {
    const { t } = useTranslation("dns")
    if (blocked) return <Status tone="idle" word={t("test.isBlocked")} />
    if (reply.ok) {
        return (
            <>
                <Status tone="ok" word={t("test.answered", { ms: reply.ms })} />
                <p className="font-mono text-xs text-text-secondary [overflow-wrap:anywhere]">
                    <bdi dir="ltr">{reply.addrs.slice(0, short ? 1 : SHOWN).join(", ")}{reply.addrs.length > (short ? 1 : SHOWN) && ", …"}</bdi>
                </p>
            </>
        )
    }
    // The server works, the name just isn't there.
    const none = reply.code === "no_name" || reply.code === "no_address"
    return <Status tone={none ? "warn" : "down"} word={t(`why.${reply.code}`, { defaultValue: t("why.silent") })} />
}
