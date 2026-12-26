import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { serversChange } from "@/components/network/dns-changes"
import { ChangeDialog } from "@/components/router/change-flow"
import { Section } from "@/components/router/parts"
import type { Change } from "@/components/router/use-armed-change"
import { panelSays } from "@/lib/panel-says"
import { useClearDNSCache, useRefreshAdList, useSetAdBlock } from "@/lib/queries/use-dns"
import { toast } from "@/lib/toast"
import { ago } from "@/lib/when"
import type { DNSView } from "@/lib/types/home-dns"

/** What is left out for the whole home, and the answers kept from before. */
export function DnsExtrasCard({ view }: { view: DNSView }) {
    const { t } = useTranslation("dns")
    const ads = useSetAdBlock()
    const refresh = useRefreshAdList()
    const clear = useClearDNSCache()
    const [now] = useState(() => Date.now())
    const [change, setChange] = useState<Change | null>(null)
    const failed = (e: Error) => toast.error(t("failed"), { description: panelSays(e.message) })

    const turnAds = (on: boolean) => ads.mutate(on, { onSuccess: () => toast.success(t(on ? "ads.on" : "ads.off")), onError: failed })
    const forget = () => clear.mutate(undefined, { onSuccess: () => toast.success(t("cache.done")), onError: failed })
    const { names, fetched_at, error } = view.ads
    return (
        <Section title={t("extras.title")}>
            <div className="divide-y divide-border-subtle border-t border-border-subtle">
                <Row
                    label={t("family.label")}
                    hint={t("family.hint")}
                    action={<Switch checked={view.family} aria-label={t("family.label")} onCheckedChange={(family) => setChange(serversChange(view, { family }))} />}
                />
                <Row
                    label={t("ads.label")}
                    hint={t("ads.hint")}
                    action={<Switch checked={view.ad_block} disabled={ads.isPending} aria-label={t("ads.label")} onCheckedChange={turnAds} />}
                >
                    {ads.isPending && <p className="mt-1 text-sm text-text-secondary" role="status">{t("ads.wait")}</p>}
                    {view.ad_block && names > 0 && (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-sm text-text-secondary">
                            <p>{t("ads.names", { count: names, n: names.toLocaleString("en-US"), ago: ago(fetched_at ? Math.max(0, now - Date.parse(fetched_at)) / 1000 : 0) })}</p>
                            <Button
                                size="sm"
                                variant="outline"
                                className="max-md:h-11"
                                loading={refresh.isPending}
                                onClick={() => refresh.mutate(undefined, { onSuccess: () => toast.success(t("ads.updated")), onError: failed })}
                            >
                                {t("ads.update")}
                            </Button>
                        </div>
                    )}
                    {error && <p className="mt-1 text-sm text-warning-text">{panelSays(error)}</p>}
                </Row>
                <Row
                    label={t("cache.label")}
                    hint={t("cache.hint")}
                    action={<Button size="sm" variant="outline" className="max-md:h-11" loading={clear.isPending} onClick={forget}>{t("cache.go")}</Button>}
                />
            </div>
            <ChangeDialog change={change} onClose={() => setChange(null)} />
        </Section>
    )
}

function Row({ label, hint, action, children }: { label: string; hint: string; action: React.ReactNode; children?: React.ReactNode }) {
    return (
        <div className="py-3.5 last:pb-0">
            <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                    <p className="text-sm font-semibold">{label}</p>
                    <p className="mt-0.5 text-sm text-text-secondary">{hint}</p>
                </div>
                {action}
            </div>
            {children}
        </div>
    )
}
