import { useMemo, useState } from "react"
import { Loader2, RefreshCw, ShieldCheck } from "lucide-react"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { settingsApi, type TLSTestResult } from "@/lib/api/settings"
import { useRegenerateCertificate } from "@/lib/queries/use-settings"
import { SettingRow, SettingsGroup } from "@/components/settings-page/settings-group"
import { cn } from "@/lib/utils"
import { day, on, type CardDef, type FieldDef, type Values } from "./catalog"
import { CopyValue, FieldRow, StatusRow, toneOf, useCardEdit, usePage } from "./settings-card"

type Mode = "off" | "acme" | "files" | "self-signed"
const MODES: Mode[] = ["off", "acme", "files", "self-signed"]

const fieldsOf = (t: TFunction<"settings">): FieldDef[] => [
    { key: "acme_email", label: t("https.email"), type: "text", placeholder: "you@example.com", show: v => v.https_mode === "acme" },
    { key: "acme_staging", label: t("https.staging"), type: "bool", onText: t("https.stagingOn"), show: v => v.https_mode === "acme" },
    { key: "tls_cert_file", label: t("https.certificate"), type: "text", mono: true, placeholder: "/etc/letsencrypt/live/example.com/fullchain.pem", show: v => v.https_mode === "files" },
    { key: "tls_key_file", label: t("https.privateKey"), type: "text", mono: true, placeholder: "/etc/letsencrypt/live/example.com/privkey.pem", show: v => v.https_mode === "files" },
]

/** The mode the panel uses at boot: certificate files, then Let's Encrypt, then self-signed. */
function modeOf(v: Values): Mode {
    if (v.tls_cert_file && v.tls_key_file) return "files"
    if (on(v.acme_enabled)) return "acme"
    return on(v.tls_self_signed) ? "self-signed" : "off"
}

export function HttpsCard({ card }: { card: CardDef }) {
    const { ctx } = usePage()
    const { t } = useTranslation("settings")
    const extra = useMemo<Values>(() => ({ https_mode: modeOf(ctx.values) }), [ctx.values])
    const [test, setTest] = useState<TLSTestResult | "running" | null>(null)
    const confirm = useConfirm()
    const regenerate = useRegenerateCertificate()
    const edit = useCardEdit(card, {
        extra,
        validate: d => {
            const e: Record<string, string> = {}
            if (d.https_mode === "acme" && !/^\S+@\S+$/.test(d.acme_email ?? "")) e.acme_email = t("https.needEmail")
            if (d.https_mode === "files") {
                if (!d.tls_cert_file?.startsWith("/")) e.tls_cert_file = t("https.fullPath")
                if (!d.tls_key_file?.startsWith("/")) e.tls_key_file = t("https.fullPath")
            }
            return e
        },
        toPayload: d => {
            const selfSigned = d.https_mode === "self-signed" ? "true" : "false"
            const want: Values = d.https_mode === "files"
                ? { acme_enabled: "false", tls_cert_file: d.tls_cert_file, tls_key_file: d.tls_key_file, tls_self_signed: selfSigned }
                : d.https_mode === "acme"
                    ? { acme_enabled: "true", acme_email: d.acme_email, acme_staging: d.acme_staging, tls_cert_file: "", tls_key_file: "", tls_self_signed: selfSigned }
                    : { acme_enabled: "false", tls_cert_file: "", tls_key_file: "", tls_self_signed: selfSigned }
            return Object.fromEntries(Object.entries(want).filter(([k, v]) => (ctx.values[k] ?? "") !== (v ?? "")))
        },
    })
    const status = card.status?.(ctx)
    const mode = (edit.editing ? edit.draft.https_mode : extra.https_mode) as Mode
    const source = edit.editing ? edit.draft : { ...ctx.values, ...extra }

    const served = ctx.status?.https.mode === "self-signed" ? ctx.status.https.cert : undefined
    const runRegenerate = async () => {
        if (!await confirm({
            title: t("https.regenTitle"),
            description: t("https.regenText"),
            confirmLabel: t("https.regenConfirm"),
        })) return
        regenerate.mutate()
    }

    const runTest = async () => {
        setTest("running")
        try {
            setTest(await settingsApi.testTLS(edit.draft.tls_cert_file ?? "", edit.draft.tls_key_file ?? ""))
        } catch {
            setTest({ success: false, error: t("https.testFailed") })
        }
    }

    return (
        <SettingsGroup
            id={card.id} icon={card.icon} title={card.title} description={card.description}
            tone={toneOf(status)}
            edit={{ editing: edit.editing, onEdit: () => { setTest(null); edit.start() } }}
            footer={edit.footer(edit.changed.length ? { text: t("catalog.effects.restart") } : null)}
        >
            {status && <StatusRow line={status} />}
            <SettingRow label={<>{t("https.mode")}{edit.editing && <span className="ms-1.5 text-[11px] font-medium text-orange-500">{t("card.restart")}</span>}</>}>
                {edit.editing ? (
                    <span role="radiogroup" aria-label={t("https.modeLabel")} className="inline-flex flex-wrap gap-0.5 rounded-lg border border-border/50 bg-muted/50 p-[3px]">
                        {MODES.map(m => (
                            <button
                                key={m} type="button" role="radio" aria-checked={mode === m}
                                onClick={() => { edit.set("https_mode", m); setTest(null) }}
                                className={cn("h-7 rounded-md px-3 text-[13px] font-medium transition-colors",
                                    mode === m ? "border border-border/80 bg-background text-foreground shadow-sm" : "border border-transparent text-muted-foreground hover:text-foreground")}
                            >{t(`https.modes.${m}`)}</button>
                        ))}
                    </span>
                ) : t(`https.modes.${mode}`)}
            </SettingRow>
            {fieldsOf(t).filter(f => f.show!(source)).map(f => <FieldRow key={f.key} card={card} f={f} edit={edit} />)}
            {edit.editing && mode === "self-signed" && (
                <SettingRow label="">
                    <p className="py-1.5 text-xs text-muted-foreground">
                        {t("https.selfSignedNote")}
                    </p>
                </SettingRow>
            )}
            {!edit.editing && served && (
                <>
                    <SettingRow label={t("https.fingerprint")} hint={t("https.fingerprintHint")} action={<CopyValue text={served.fingerprint} />}>
                        <span className="font-mono text-xs [overflow-wrap:anywhere]">{served.fingerprint}</span>
                    </SettingRow>
                    {!!served.domains?.length && (
                        <SettingRow label={t("https.names")}>
                            <span dir="ltr" className="[overflow-wrap:anywhere]">{served.domains.join(", ")}</span>
                        </SettingRow>
                    )}
                    <SettingRow label="" hint={t("https.regenHint")}>
                        <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={runRegenerate} disabled={regenerate.isPending}>
                            {regenerate.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}{t("https.regen")}
                        </Button>
                    </SettingRow>
                </>
            )}
            {edit.editing && mode === "files" && (
                <SettingRow label="" hint={testHint(test, t)}>
                    <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5" onClick={runTest} disabled={test === "running" || !edit.draft.tls_cert_file || !edit.draft.tls_key_file}>
                        {test === "running" ? <Loader2 className="size-3.5 animate-spin" /> : <ShieldCheck className="size-3.5" />}{t("https.test")}
                    </Button>
                </SettingRow>
            )}
        </SettingsGroup>
    )
}

function testHint(test: TLSTestResult | "running" | null, t: TFunction<"settings">) {
    if (!test || test === "running") return undefined
    if (!test.success) return <span className="text-red-500">{test.error}</span>
    const text = t("https.testResult", { issuer: test.issuer ?? t("https.valid"), domains: (test.domains ?? []).join(", "), date: day(test.not_after) })
    return <span className={test.warning ? "text-amber-600 dark:text-amber-500" : "text-emerald-600 dark:text-emerald-500"}>{test.warning ? `${test.warning}. ` : t("https.loadsFine")}{text}</span>
}
