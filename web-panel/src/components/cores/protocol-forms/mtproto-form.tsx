import { useTranslation } from "react-i18next"
import { Checkbox } from "@/components/ui/checkbox"
import type { MtprotoSettings, MtprotoModes } from "@/lib/types/cores"
import {
    TextSetting,
    NumberSetting,
    SwitchSetting,
    SelectSetting,
    ListSetting,
    SettingRow,
} from "./settings-fields"
import { FormSection } from "./shared-fields"

// label and hint are keys under cores:mtproto.
const MODE_LABELS: { key: keyof MtprotoModes; label: string; hint: string }[] = [
    { key: "classic", label: "modeClassic", hint: "modeClassicHint" },
    { key: "secure", label: "modeSecure", hint: "modeSecureHint" },
    { key: "tls", label: "modeTls", hint: "modeTlsHint" },
]

/** Mbps <-> bytes/sec, the unit telemt's rate limiter takes. */
const MBPS_TO_BPS = 1_000_000 / 8
const toMbps = (bps: number | undefined) =>
    bps && bps > 0 ? Math.round((bps / MBPS_TO_BPS) * 10) / 10 : 0
const fromMbps = (mbps: number) => (mbps > 0 ? Math.round(mbps * MBPS_TO_BPS) : 0)

export function MtprotoForm({
    value,
    onChange,
    builtIn,
    errors = {},
}: {
    value: MtprotoSettings
    onChange: (v: MtprotoSettings) => void
    /** the tunnel lives on the panel's built-in node */
    builtIn: boolean
    errors?: Record<string, string>
}) {
    const { t } = useTranslation("cores")
    const set = (patch: Partial<MtprotoSettings>) => onChange({ ...value, ...patch })
    const modes: MtprotoModes = value.modes ?? { classic: true, secure: true, tls: true }
    const setMode = (key: keyof MtprotoModes, on: boolean) =>
        set({ modes: { ...modes, [key]: on } })

    const extraDomains = value.tls_domains_extra ?? []
    const hasDomain = (value.tls_domain ?? "").trim() !== "" || extraDomains.length > 0
    // FakeTLS with no SNI cannot produce a client secret, so it is simply not
    // offered — mirror that here instead of letting the checkbox lie.
    const tlsOffered = !!modes.tls && hasDomain
    const linkMode = value.link_mode ?? "auto"
    const effectiveLinkMode =
        linkMode !== "auto"
            ? linkMode
            : tlsOffered
              ? "tls"
              : modes.secure
                ? "secure"
                : modes.classic
                  ? "classic"
                  : null

    return (
        <div className="space-y-5">
            <FormSection
                title={t("mtproto.camouflageTitle")}
                description={t("mtproto.camouflageDescription")}
            >
                <div className="space-y-2">
                    {MODE_LABELS.map(({ key, label, hint }) => (
                        <label
                            key={key}
                            className="flex cursor-pointer items-center gap-3 rounded-lg border p-2.5"
                        >
                            <Checkbox
                                checked={modes[key] ?? false}
                                onCheckedChange={(c) => setMode(key, c === true)}
                            />
                            <div>
                                <div className="text-sm font-medium">{t(`mtproto.${label}`)}</div>
                                <div className="text-xs text-muted-foreground">{t(`mtproto.${hint}`)}</div>
                            </div>
                        </label>
                    ))}
                </div>
                {errors.modes && <p className="text-xs text-destructive">{errors.modes}</p>}

                {modes.tls && (
                    <>
                        <TextSetting
                            label={t("mtproto.sniDomain")}
                            value={value.tls_domain || ""}
                            onChange={(v) => set({ tls_domain: v })}
                            placeholder={t("mtproto.sniPlaceholder")}
                            mono
                            error={errors.tls_domain}
                            description={t("mtproto.sniDescription")}
                        />
                        <ListSetting
                            label={t("mtproto.extraSni")}
                            values={extraDomains}
                            onChange={(v) => set({ tls_domains_extra: v })}
                            placeholder="another.example.com"
                            description={t("mtproto.extraSniDescription")}
                        />
                        <TextSetting
                            label={t("mtproto.maskHost")}
                            value={value.mask_host || ""}
                            onChange={(v) => set({ mask_host: v })}
                            placeholder={t("mtproto.maskHostPlaceholder")}
                            mono
                            description={t("mtproto.maskHostDescription")}
                        />
                        <SelectSetting
                            label={t("mtproto.unknownSni")}
                            value={value.unknown_sni_action ?? "accept"}
                            onChange={(v) =>
                                set({ unknown_sni_action: v as "accept" | "drop" })
                            }
                            options={[
                                { value: "accept", label: t("mtproto.unknownSniAccept") },
                                { value: "drop", label: t("mtproto.unknownSniDrop") },
                            ]}
                            description={t("mtproto.unknownSniDescription")}
                        />
                        <SwitchSetting
                            label={t("mtproto.maskBad")}
                            checked={value.mask ?? true}
                            onChange={(v) => set({ mask: v })}
                            description={t("mtproto.maskBadDescription")}
                        />
                        <SwitchSetting
                            label={t("mtproto.tlsEmulation")}
                            checked={value.tls_emulation ?? true}
                            onChange={(v) => set({ tls_emulation: v })}
                            description={t("mtproto.tlsEmulationDescription")}
                        />
                    </>
                )}
            </FormSection>

            <FormSection
                title={t("mtproto.linksTitle")}
                description={t("mtproto.linksDescription")}
            >
                <SelectSetting
                    label={t("mtproto.issueLinksFor")}
                    value={linkMode}
                    onChange={(v) => set({ link_mode: v as MtprotoSettings["link_mode"] })}
                    options={[
                        { value: "auto", label: t("mtproto.linkAuto") },
                        { value: "tls", label: t("mtproto.modeTls") },
                        { value: "secure", label: t("mtproto.modeSecure") },
                        { value: "classic", label: t("mtproto.modeClassic") },
                    ]}
                    error={errors.link_mode}
                    description={
                        effectiveLinkMode
                            ? t("mtproto.usersGet", { mode: effectiveLinkMode })
                            : t("mtproto.noUsableMode")
                    }
                />
                <SwitchSetting
                    label={t("mtproto.offerEvery")}
                    checked={value.link_all_modes ?? false}
                    onChange={(v) => set({ link_all_modes: v })}
                    description={t("mtproto.offerEveryDescription")}
                />
            </FormSection>

            <FormSection title={t("mtproto.routing")}>
                {builtIn ? (
                    <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs text-muted-foreground">
                        {t("mtproto.builtInNote")}
                    </div>
                ) : (
                    <>
                        <SwitchSetting
                            label={t("mtproto.middleProxy")}
                            checked={value.middle_proxy ?? false}
                            onChange={(v) => set({ middle_proxy: v })}
                            description={t("mtproto.middleProxyDescription")}
                        />
                        <TextSetting
                            label={t("mtproto.adTag")}
                            value={value.adtag_default || ""}
                            onChange={(v) => set({ adtag_default: v })}
                            placeholder={t("mtproto.adTagPlaceholder")}
                            mono
                            error={errors.adtag_default}
                            description={t("mtproto.adTagDescription")}
                        />
                    </>
                )}
            </FormSection>

            <FormSection
                title={t("mtproto.limits")}
                description={t("mtproto.limitsDescription")}
            >
                <SettingRow
                    label={t("mtproto.speedCap")}
                    description={t("mtproto.speedCapDescription")}
                >
                    <div className="grid grid-cols-2 gap-3">
                        <NumberSetting
                            label={t("mtproto.uploadMbps")}
                            value={toMbps(value.rate_limit_up_bps)}
                            onChange={(v) => set({ rate_limit_up_bps: fromMbps(v) })}
                            min={0}
                        />
                        <NumberSetting
                            label={t("mtproto.downloadMbps")}
                            value={toMbps(value.rate_limit_down_bps)}
                            onChange={(v) => set({ rate_limit_down_bps: fromMbps(v) })}
                            min={0}
                        />
                    </div>
                </SettingRow>
                <NumberSetting
                    label={t("mtproto.deviceWindow")}
                    value={value.unique_ip_window_secs ?? 0}
                    onChange={(v) => set({ unique_ip_window_secs: v })}
                    min={0}
                    description={t("mtproto.deviceWindowDescription")}
                />
            </FormSection>

            <FormSection title={t("mtproto.advanced")}>
                <SelectSetting
                    label={t("mtproto.logLevel")}
                    value={value.log_level ?? "normal"}
                    onChange={(v) => set({ log_level: v as MtprotoSettings["log_level"] })}
                    options={[
                        { value: "silent", label: t("mtproto.logSilent") },
                        { value: "normal", label: t("mtproto.logNormal") },
                        { value: "verbose", label: t("mtproto.logVerbose") },
                        { value: "debug", label: t("mtproto.logDebug") },
                    ]}
                    description={t("mtproto.logLevelDescription")}
                />
                <NumberSetting
                    label={t("mtproto.backlog")}
                    value={value.listen_backlog ?? 0}
                    onChange={(v) => set({ listen_backlog: v })}
                    min={0}
                    description={t("mtproto.backlogDescription")}
                />
                <SettingRow
                    label={t("mtproto.loopbackPorts")}
                    description={t("mtproto.loopbackPortsDescription")}
                >
                    <div className="grid grid-cols-2 gap-3">
                        <NumberSetting
                            label={t("mtproto.metricsPort")}
                            value={value.metrics_port ?? 0}
                            onChange={(v) => set({ metrics_port: v })}
                            min={0}
                            zeroLabel={t("mtproto.auto")}
                        />
                        <NumberSetting
                            label={t("mtproto.egressPort")}
                            value={value.socks_port ?? 0}
                            onChange={(v) => set({ socks_port: v })}
                            min={0}
                            zeroLabel={t("mtproto.auto")}
                        />
                    </div>
                </SettingRow>
            </FormSection>
        </div>
    )
}
