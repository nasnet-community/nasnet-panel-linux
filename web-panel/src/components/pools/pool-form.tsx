import { useState, type FormEvent, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { num } from "./pool-display"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { defaultPool, emptySource, type OutboundPool, type PoolSettings } from "@/lib/api/outbound-pools"
import type { BalancingRule, Outbound, ReverseTunnelTarget } from "@/lib/types"

const selectClass = "h-10 w-full rounded-md border border-border bg-surface-alt px-3 text-sm"
function Field({ label, children }: { label: string, children: ReactNode }) {
    return <label className="grid gap-1.5 text-sm"><span className="font-medium">{label}</span>{children}</label>
}
export function PoolForm({ pool, balancers, outbounds, tunnels = [], pending, onClose, onSave, maxThreads = 2000 }: {
    pool?: OutboundPool
    /** Node-wide scan budget: 32 on the built-in node, 2000 on remote nodes. */
    maxThreads?: number
    balancers: BalancingRule[]
    outbounds: Outbound[]
    tunnels?: ReverseTunnelTarget[]
    pending: boolean
    onClose: () => void
    onSave: (settings: PoolSettings) => Promise<void>
}) {
    const { t } = useTranslation("cores")
    const [step, setStep] = useState(0)
    const [bulk, setBulk] = useState("")
    const [bulkError, setBulkError] = useState("")
    const steps = [t("pools.form.stepSources"), t("pools.form.stepScanning"), t("pools.form.stepRouting")]
    const [form, setForm] = useState<PoolSettings>(() => pool
        ? { ...pool, sources: pool.sources.map(s => ({ ...emptySource(), ...s })), fallback_tag: pool.balancer.fallback_tag }
        : defaultPool())
    const update = <K extends keyof PoolSettings>(key: K, value: PoolSettings[K]) => setForm(f => ({ ...f, [key]: value }))
    const submit = (event: FormEvent) => {
        event.preventDefault()
        if (step < 2) { setStep(step + 1); return }
        void onSave({ ...form, test_urls: form.test_urls.map(url => url.trim()).filter(Boolean) })
    }
    const addBulk = () => {
        const urls = [...new Set(bulk.split(/\s+/).map(url => url.trim()).filter(Boolean))]
        const existing = form.sources.filter(source => source.url || source.links)
        if (!urls.length || existing.length + urls.length > 20) { setBulkError(t("pools.form.bulkCount")); return }
        try { for (const raw of urls) { const url = new URL(raw); if (!["https:", "http:"].includes(url.protocol)) throw new Error() } }
        catch { setBulkError(t("pools.form.bulkInvalid")); return }
        update("sources", [...existing, ...urls.map(url => ({ ...emptySource(), url, name: new URL(url).hostname }))])
        setBulk(""); setBulkError("")
    }
    const number = (key: keyof PoolSettings, label: string, min: number, max: number, scale = 1) => <Field label={label}>
        <Input type="number" required min={min} max={max} value={Number(form[key]) / scale} onChange={e => update(key, Number(e.target.value) * scale)} />
    </Field>
    return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
        <DialogContent className="max-w-3xl max-h-[90dvh] overflow-hidden p-0 gap-0 flex flex-col">
            <DialogHeader className="px-6 pt-6 pb-4"><DialogTitle>{pool ? t("pools.card.edit") : t("pools.form.createTitle")}</DialogTitle>
                <DialogDescription>{t("pools.form.description")}</DialogDescription></DialogHeader>
            <form onSubmit={submit} className="flex flex-col min-h-0">
                <nav aria-label={t("pools.form.stepsAria")} className="flex border-y px-6 py-3 gap-2 bg-muted/20">
                    {steps.map((label, index) => <button key={label} type="button" disabled={!pool && index > step} onClick={() => setStep(index)} aria-current={step === index ? "step" : undefined} className={cn("flex-1 flex items-center justify-center gap-2 rounded-md px-2 py-2 text-xs transition-colors", step === index ? "bg-background font-semibold shadow-sm border" : "text-muted-foreground disabled:opacity-40")}><span className={cn("inline-flex size-5 items-center justify-center rounded-full text-[11px]", step === index ? "bg-primary text-primary-foreground" : "bg-muted")}>{num(index + 1)}</span>{label}</button>)}
                </nav>
                <div className="overflow-y-auto min-h-0 p-6 space-y-5">
                {step === 0 && <>

                <Field label={t("pools.form.name")}><Input required maxLength={100} value={form.name} onChange={e => update("name", e.target.value)} placeholder={t("pools.form.namePlaceholder")} /></Field>
                <div className="space-y-3">
                    <div className="flex items-center justify-between"><h3 className="font-medium">{t("pools.tabs.sources")}</h3><Button type="button" size="sm" variant="outline" disabled={form.sources.length >= 20} onClick={() => update("sources", [...form.sources, emptySource()])}>{t("pools.form.addSource")}</Button></div>
                    {form.sources.map((source, index) => {
                        const change = (patch: Partial<typeof source>) => update("sources", form.sources.map((s, i) => i === index ? { ...s, ...patch } : s))
                        return <fieldset key={source.id ?? `new-${index}`} className="rounded-lg border p-3 space-y-3">
                            <legend className="px-1 text-xs text-muted-foreground">{t("pools.sources.sourceN", { n: index + 1 })}</legend>
                            <div className="grid sm:grid-cols-2 gap-3">
                                <Field label={t("pools.form.sourceLabel")}><Input value={source.name} maxLength={100} onChange={e => change({ name: e.target.value })} placeholder={t("pools.sources.sourceN", { n: index + 1 })} /></Field>
                                <Field label={t("pools.form.inputType")}><select className={selectClass} value={source.kind} onChange={e => change({ kind: e.target.value as "url" | "links" })}><option value="url">{t("pools.form.subscriptionUrl")}</option><option value="links">{t("pools.form.pastedLinks")}</option></select></Field>
                            </div>
                            {source.kind === "url" ? <>
                                <Field label={t("pools.form.subscriptionUrl")}><Input type="url" required dir="ltr" value={source.url} onChange={e => change({ url: e.target.value })} placeholder="https://provider.example/subscription" /></Field>
                                <details><summary className="text-xs text-muted-foreground cursor-pointer">{t("pools.form.sourceOptions")}</summary><div className="space-y-3 mt-3">
                                    <Field label={t("pools.form.userAgent")}><Input value={source.user_agent} onChange={e => change({ user_agent: e.target.value })} maxLength={512} /></Field>
                                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={source.allow_private} onChange={e => change({ allow_private: e.target.checked })} />{t("pools.form.allowPrivate")}</label>
                                </div></details>
                            </> : <Field label={t("pools.form.configLinks")}><Textarea required rows={5} dir="ltr" value={source.links} onChange={e => change({ links: e.target.value })} className="font-mono text-xs" placeholder="vless://…" /></Field>}
                            {form.sources.length > 1 && <Button type="button" variant="ghost" size="sm" onClick={() => update("sources", form.sources.filter((_, i) => i !== index))}>{t("pools.form.removeSource")}</Button>}
                        </fieldset>
                    })}
                </div>

                <details className="rounded-lg border border-dashed p-3"><summary className="text-xs font-medium cursor-pointer">{t("pools.form.bulkSummary")}</summary><div className="space-y-2 mt-3"><Textarea aria-label={t("pools.form.bulkAria")} value={bulk} onChange={e => setBulk(e.target.value)} rows={3} placeholder={t("pools.form.bulkPlaceholder")} />{bulkError && <p role="alert" className="text-xs text-destructive">{bulkError}</p>}<Button type="button" variant="outline" size="sm" onClick={addBulk}>{t("pools.form.addUrls")}</Button></div></details>
                </>}
                {step === 2 && <>
                <div className="rounded-lg bg-muted/30 p-4 text-sm"><p className="font-medium">{form.name}</p><p className="text-muted-foreground text-xs mt-1">{t("pools.form.summary", { sources: form.sources.length, threads: num(form.concurrency), max: form.max_active })}</p></div>
                <fieldset className="space-y-3"><legend className="font-medium mb-3">{t("pools.form.balancerLegend")}</legend>
                    <Field label={t("pools.form.targetBalancer")}><select disabled={!!pool} className={selectClass} value={form.balancer_id} onChange={e => {
                        const id = Number(e.target.value); const balancer = balancers.find(b => b.id === id)
                        setForm(f => ({ ...f, balancer_id: id, fallback_tag: balancer?.fallback_tag || "" }))
                    }}><option value={0}>{t("pools.form.newBalancer")}</option>{balancers.filter(b => b.enabled).map(b => <option key={b.id} value={b.id}>{b.tag}</option>)}</select></Field>
                    {!form.balancer_id && <div className="grid sm:grid-cols-2 gap-3">
                        <Field label={t("pools.form.balancerTag")}><Input required maxLength={100} value={form.balancer_tag} onChange={e => update("balancer_tag", e.target.value)} placeholder="upstream-pool" /></Field>
                        <Field label={t("pools.form.strategy")}><select className={selectClass} value={form.strategy} onChange={e => update("strategy", e.target.value)}><option value="leastping">{t("pools.strategy.leastping")}</option><option value="random">{t("pools.strategy.random")}</option><option value="roundrobin">{t("pools.strategy.roundrobin")}</option><option value="leastload">{t("pools.strategy.leastload")}</option></select></Field>
                    </div>}
                    <Field label={t("pools.form.fallbackOutbound")}><select required disabled={!!pool} className={selectClass} value={form.fallback_tag} onChange={e => update("fallback_tag", e.target.value)}><option value="">{t("pools.form.chooseFallback")}</option>{outbounds.filter(o => !o.managed_pool_id && !o.is_disabled).map(o => <option key={o.id} value={o.tag}>{o.tag} · {o.protocol}</option>)}{tunnels.map(tun => <option key={`rvs-${tun.id}`} value={tun.tag}>{tun.tag} · {t("pools.form.reverseTunnel")}</option>)}</select></Field>
                    <p className="text-xs text-muted-foreground">{t("pools.form.fallbackHint")} {pool && t("pools.form.fallbackHintEdit")}</p>
                </fieldset>
                </>}
                {step === 1 && <>
                <fieldset className="space-y-3"><legend className="font-medium mb-3">{t("pools.form.scanLegend")}</legend>
                    <Field label={t("pools.sources.scanMode")}><select className={selectClass} value={form.stop_when_full ? "fill" : "all"} onChange={e => update("stop_when_full", e.target.value === "fill")}><option value="fill">{t("pools.form.modeFill")}</option><option value="all">{t("pools.form.modeAll")}</option></select></Field>
                    <div className="grid grid-cols-2 gap-3">
                        {number("max_active", t("pools.form.maxActive"), 1, 1000)}
                        {number("concurrency", t("pools.sources.threads"), 1, maxThreads)}
                        {number("refresh_seconds", t("pools.form.refreshMinutes"), 1, 10080, 60)}
                        {number("rescan_seconds", t("pools.form.rescanMinutes"), 1, 10080, 60)}
                    </div>
                    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.enabled} onChange={e => update("enabled", e.target.checked)} />{t("pools.form.enableSchedule")}</label>
                    <p className="text-xs text-muted-foreground">{t("pools.form.threadsHint")}</p>
                    <p className="text-xs text-muted-foreground">{t("pools.form.pauseHint")}</p>
                </fieldset>
                <details className="rounded-lg border p-3"><summary className="font-medium text-sm cursor-pointer">{t("pools.form.probeSummary")}</summary><div className="mt-4 space-y-3">
                    <Field label={t("pools.form.probeUrls")}><Textarea required rows={3} dir="ltr" value={form.test_urls.join("\n")} onChange={e => update("test_urls", e.target.value.split("\n"))} /></Field>
                    <div className="grid grid-cols-2 gap-3">
                        {number("max_delay_ms", t("pools.form.maxDelay"), 100, 30000)}
                        {number("retries", t("pools.sources.retries"), 0, 3)}
                        {number("failure_threshold", t("pools.form.failureThreshold"), 1, 10)}
                        {number("max_source_links", t("pools.form.linksPerSource"), 1, 100000)}
                        {number("max_source_bytes", t("pools.form.sourceSize"), 1, 64, 1048576)}
                        {number("max_candidates", t("pools.form.maxCandidates"), form.max_active, 100000)}
                    </div>
                </div></details>
                </>}
                </div>
                <div className="flex items-center justify-between gap-3 border-t bg-popover px-6 py-4">
                    <span className="text-xs text-muted-foreground">{t("pools.form.stepOf", { step: step + 1, total: 3 })}</span>
                    <div className="flex gap-2"><Button type="button" variant="outline" disabled={pending} onClick={() => step > 0 ? setStep(step - 1) : onClose()}>{step > 0 ? t("create.back") : t("addUser.cancel")}</Button><Button type="submit" disabled={pending}>{pending ? t("create.saving") : step < 2 ? t("pools.form.continue") : t("pools.form.save")}</Button></div>
                </div>
            </form>
        </DialogContent>
    </Dialog>
}
