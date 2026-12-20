import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Callout, Disclosure } from "@/components/connection-dialog/section"
import { TLSSettings, TLS_FINGERPRINTS, AgentCertificate, TLSCertificate, SNI } from "@/lib/types"
import { useCertificates, useSNIs } from "@/lib/queries"
import * as React from "react"
import { useTranslation } from "react-i18next"

const TLS_VERSIONS = [
    { value: "", label: "Default" },
    { value: "1.0", label: "TLS 1.0" },
    { value: "1.1", label: "TLS 1.1" },
    { value: "1.2", label: "TLS 1.2" },
    { value: "1.3", label: "TLS 1.3" },
]

// Radix Select cannot represent "" as an item value, so "Default" rides on a
// sentinel and is mapped back to "" when written.
const DEFAULT_SENTINEL = "__default__"
const toSelectValue = (v?: string) => (v ? v : DEFAULT_SENTINEL)
const fromSelectValue = (v: string) => (v === DEFAULT_SENTINEL ? "" : v)

function TLSVersionSelect({ value, onChange }: { value?: string; onChange: (v: string) => void }) {
    const { t } = useTranslation("common")
    return (
        <Select value={toSelectValue(value)} onValueChange={(v) => onChange(fromSelectValue(v))}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
                {TLS_VERSIONS.map((o) => (
                    <SelectItem key={o.value || "default"} value={o.value || DEFAULT_SENTINEL}>{o.value ? o.label : t("tls.default")}</SelectItem>
                ))}
            </SelectContent>
        </Select>
    )
}

interface TLSFormProps {
    settings?: TLSSettings
    onChange: (settings: TLSSettings) => void
    isOutbound?: boolean
}

export function TLSForm({
    settings,
    onChange,
    isOutbound = false,
}: TLSFormProps) {
    const data = settings || {}
    const { t } = useTranslation("common")
    const { data: certificates = [] } = useCertificates()
    const { data: domains = [] } = useSNIs()

    // Filter for public/valid certs if needed, or just show all valid ones
    const availableCerts = certificates.filter((c: AgentCertificate) => !c.is_revoked && c.is_valid && c.type === "public")
    // All SNI domains are valid certificate sources
    const availableDomains = domains as SNI[]

    const hasAnyManaged = availableCerts.length > 0 || availableDomains.length > 0

    const handleCertChange = (updates: Partial<TLSCertificate>) => {
        const currentCert = data.certificates?.[0] || {}
        onChange({
            ...data,
            certificates: [{ ...currentCert, ...updates }],
        })
    }

    const currentCert = data.certificates?.[0] || {}

    // Determine the current managed selection value from cert data
    const getManagedValue = (): string => {
        if ((currentCert.id || 0) > 0) return `cert-${currentCert.id}`
        if ((currentCert.sniId || 0) > 0) return `sni-${currentCert.sniId}`
        return "0"
    }

    // Track managed mode locally, initializing based on whether an ID is present
    const [isManagedMode, setIsManagedMode] = React.useState(() => {
        if ((currentCert.id || 0) > 0) return true
        if ((currentCert.sniId || 0) > 0) return true
        return false
    })

    // Sync local state if external prop changes (e.g. initial load)
    React.useEffect(() => {
        if ((currentCert.id || 0) > 0 || (currentCert.sniId || 0) > 0) {
            setIsManagedMode(true)
        }
    }, [currentCert.id, currentCert.sniId])

    // Local text state for ALPN to prevent comma from being eaten during typing
    const [alpnText, setAlpnText] = React.useState(() => (data.alpn || []).join(", "))
    const alpnFocused = React.useRef(false)
    const alpnKey = JSON.stringify(data.alpn || [])
    React.useEffect(() => {
        if (!alpnFocused.current) {
            setAlpnText((data.alpn || []).join(", "))
        }
    }, [alpnKey])

    const handleManagedSelect = (value: string) => {
        if (value === "0") {
            handleCertChange({ id: 0, sniId: 0, certificateFile: "", keyFile: "" })
            return
        }
        if (value.startsWith("cert-")) {
            const certId = Number(value.replace("cert-", ""))
            handleCertChange({ id: certId, sniId: 0, certificateFile: "", keyFile: "" })
        } else if (value.startsWith("sni-")) {
            const sniId = Number(value.replace("sni-", ""))
            handleCertChange({ id: 0, sniId, certificateFile: "", keyFile: "" })
        }
    }

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>{t("tls.serverName")}</Label>
                    <Input
                        placeholder="example.com"
                        value={data.serverName || ""}
                        onChange={(e) => onChange({ ...data, serverName: e.target.value })}
                    />
                </div>
                <div className="space-y-2">
                    <Label>{t("tls.fingerprint")}</Label>
                    <Select
                        value={data.fingerprint || "chrome"}
                        onValueChange={(v) => onChange({ ...data, fingerprint: v })}
                    >
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            {TLS_FINGERPRINTS.map((f) => (
                                <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                        {t("tls.fingerprintHelp")}
                    </p>
                </div>
            </div>

            <div className="space-y-2">
                <Label>ALPN</Label>
                <Input
                    placeholder="h2, http/1.1"
                    value={alpnText}
                    onFocus={() => { alpnFocused.current = true }}
                    onChange={(e) => {
                        setAlpnText(e.target.value)
                        onChange({
                            ...data,
                            alpn: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                        })
                    }}
                    onBlur={() => {
                        alpnFocused.current = false
                        const parsed = alpnText.split(",").map((s) => s.trim()).filter(Boolean)
                        setAlpnText(parsed.join(", "))
                    }}
                />
            </div>

            {!isOutbound && (
                <div className="space-y-4 rounded-md border p-4">
                    <div className="flex items-center justify-between">
                        <Label>{t("tls.certSource")}</Label>
                        <div className="flex items-center gap-2">
                            <span className={!isManagedMode ? "font-bold" : "text-muted-foreground"}>{t("tls.filePath")}</span>
                            <Switch
                                checked={isManagedMode}
                                onCheckedChange={(checked) => {
                                    setIsManagedMode(checked)
                                    if (checked) {
                                        // Switch to managed: clear paths, keeping IDs 0 initially until selected
                                        handleCertChange({ id: 0, sniId: 0, certificateFile: "", keyFile: "" })
                                    } else {
                                        // Switch to manual: clear IDs
                                        handleCertChange({ id: 0, sniId: 0 })
                                    }
                                }}
                            />
                            <span className={isManagedMode ? "font-bold" : "text-muted-foreground"}>{t("tls.managed")}</span>
                        </div>
                    </div>

                    {isManagedMode ? (
                        <div className="space-y-2">
                            <Label>{t("tls.selectCert")}</Label>
                            {!hasAnyManaged ? (
                                <Callout tone="warning">
                                    {t("tls.noManaged")}
                                </Callout>
                            ) : (
                                <Select value={getManagedValue()} onValueChange={handleManagedSelect}>
                                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="0">{t("tls.selectCertPlaceholder")}</SelectItem>
                                        {availableDomains.length > 0 && (
                                            <SelectGroup>
                                                <SelectLabel>{t("tls.domains")}</SelectLabel>
                                                {availableDomains.map((d: SNI) => (
                                                    <SelectItem key={`sni-${d.id}`} value={`sni-${d.id}`}>
                                                        {d.domain}{d.expires_at && d.expires_at !== "0001-01-01T00:00:00Z" ? ` ${t("tls.expires", { date: d.expires_at.split('T')[0] })}` : ""}
                                                    </SelectItem>
                                                ))}
                                            </SelectGroup>
                                        )}
                                        {availableCerts.length > 0 && (
                                            <SelectGroup>
                                                <SelectLabel>{t("tls.certificates")}</SelectLabel>
                                                {availableCerts.map((c: AgentCertificate) => (
                                                    <SelectItem key={`cert-${c.id}`} value={`cert-${c.id}`}>
                                                        {c.common_name} {t("tls.expires", { date: c.not_after.split('T')[0] })}
                                                    </SelectItem>
                                                ))}
                                            </SelectGroup>
                                        )}
                                    </SelectContent>
                                </Select>
                            )}
                        </div>
                    ) : (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <Label>{t("tls.certFile")}</Label>
                                <Input
                                    placeholder="/etc/ssl/certs/server.crt"
                                    value={currentCert.certificateFile || ""}
                                    onChange={(e) => handleCertChange({ certificateFile: e.target.value })}
                                />
                            </div>
                            <div className="space-y-2">
                                <Label>{t("tls.keyFile")}</Label>
                                <Input
                                    placeholder="/etc/ssl/private/server.key"
                                    value={currentCert.keyFile || ""}
                                    onChange={(e) => handleCertChange({ keyFile: e.target.value })}
                                />
                            </div>
                        </div>
                    )}

                    {/* Per-certificate options; apply regardless of source (managed or file path) */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t">
                        <div className="flex items-center gap-2 pt-2">
                            <Switch
                                id="cert-buildChain"
                                checked={currentCert.buildChain ?? false}
                                onCheckedChange={(checked) => handleCertChange({ buildChain: checked })}
                            />
                            <Label htmlFor="cert-buildChain">{t("tls.buildChain")}</Label>
                        </div>
                        <div className="flex items-center gap-2 pt-2">
                            <Switch
                                id="cert-oneTimeLoading"
                                checked={currentCert.oneTimeLoading ?? false}
                                onCheckedChange={(checked) => handleCertChange({ oneTimeLoading: checked })}
                            />
                            <Label htmlFor="cert-oneTimeLoading">{t("tls.oneTimeLoading")}</Label>
                        </div>
                    </div>
                    <div className="space-y-2">
                        <Label>{t("tls.ocsp")}</Label>
                        <Input
                            type="number"
                            placeholder="0"
                            value={currentCert.ocspStapling ?? ""}
                            onChange={(e) => handleCertChange({ ocspStapling: parseInt(e.target.value) || 0 })}
                        />
                        <p className="text-xs text-muted-foreground">{t("tls.ocspHelp")}</p>
                    </div>
                </div>
            )}

            {isOutbound && (
                <p className="text-xs text-muted-foreground">
                    {t("tls.selfSignedHint")}
                </p>
            )}

            <div className="flex items-center justify-between">
                <div>
                    <Label>{t("tls.rejectUnknownSni")}</Label>
                    <p className="text-xs text-muted-foreground">{t("tls.rejectUnknownSniHelp")}</p>
                </div>
                <Switch
                    checked={data.rejectUnknownSni ?? false}
                    onCheckedChange={(checked) => onChange({ ...data, rejectUnknownSni: checked })}
                />
            </div>

            <AdvancedTLSSection data={data} onChange={onChange} isOutbound={isOutbound} />
            <ECHSection data={data} onChange={onChange} />
        </div>
    )
}

function AdvancedTLSSection({ data, onChange, isOutbound }: { data: TLSSettings; onChange: (s: TLSSettings) => void; isOutbound: boolean }) {
    const { t } = useTranslation("common")
    // Local text state for curve preferences to prevent comma from being
    // eaten during typing (same trick as ALPN above).
    const [curveText, setCurveText] = React.useState(() => (data.curvePreferences || []).join(", "))
    const curveFocused = React.useRef(false)
    const curveKey = JSON.stringify(data.curvePreferences || [])
    React.useEffect(() => {
        if (!curveFocused.current) {
            setCurveText((data.curvePreferences || []).join(", "))
        }
    }, [curveKey])

    return (
        <Disclosure title={t("tls.advanced")} summary={t("tls.advancedSummary")}>
                    <div className="flex items-center justify-between">
                        <Label>{t("tls.sessionResumption")}</Label>
                        <Switch
                            checked={data.enableSessionResumption ?? false}
                            onCheckedChange={(checked) => onChange({ ...data, enableSessionResumption: checked })}
                        />
                    </div>
                    {/* Disable System Root CAs is most meaningful on the
                        outbound (client trust store) but xray accepts it
                        on inbound configs too — show on both. */}
                    <div className="flex items-center justify-between">
                        <Label>{t("tls.disableSystemRoot")}</Label>
                        <Switch
                            checked={data.disableSystemRoot ?? false}
                            onCheckedChange={(checked) => onChange({ ...data, disableSystemRoot: checked })}
                        />
                    </div>
                    {isOutbound && !data.disableSystemRoot && (
                        <div className="flex items-center justify-between gap-4">
                            <div className="space-y-0.5">
                                <Label>{t("tls.useSystemCa")}</Label>
                                <p className="text-xs text-muted-foreground">
                                    {t("tls.useSystemCaHelp")}
                                </p>
                            </div>
                            <Switch
                                checked={data.useSystemCA ?? false}
                                onCheckedChange={(checked) => onChange({ ...data, useSystemCA: checked })}
                            />
                        </div>
                    )}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <Label>{t("tls.minVersion")}</Label>
                            <TLSVersionSelect value={data.minVersion} onChange={(v) => onChange({ ...data, minVersion: v })} />
                        </div>
                        <div className="space-y-2">
                            <Label>{t("tls.maxVersion")}</Label>
                            <TLSVersionSelect value={data.maxVersion} onChange={(v) => onChange({ ...data, maxVersion: v })} />
                        </div>
                    </div>
                    <div className="space-y-2">
                        <Label>{t("tls.cipherSuites")}</Label>
                        <Input
                            placeholder="TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384"
                            value={data.cipherSuites || ""}
                            onChange={(e) => onChange({ ...data, cipherSuites: e.target.value })}
                        />
                    </div>
                    {isOutbound && (
                        <div className="space-y-2">
                            <Label>{t("tls.pinnedPeer")}</Label>
                            <Input
                                placeholder={t("tls.pinnedPeerPlaceholder")}
                                value={data.pinnedPeerCertSha256 || ""}
                                onChange={(e) => onChange({ ...data, pinnedPeerCertSha256: e.target.value })}
                            />
                        </div>
                    )}
                    <div className="space-y-2">
                        <Label>{t("tls.verifyByName")}</Label>
                        <Input
                            placeholder="example.com"
                            value={data.verifyPeerCertByName || ""}
                            onChange={(e) => onChange({ ...data, verifyPeerCertByName: e.target.value })}
                        />
                        <p className="text-xs text-muted-foreground">{t("tls.verifyByNameHelp")}</p>
                    </div>
                    <div className="space-y-2">
                        <Label>{t("tls.curves")}</Label>
                        <Input
                            placeholder="X25519, CurveP256"
                            value={curveText}
                            onFocus={() => { curveFocused.current = true }}
                            onChange={(e) => {
                                setCurveText(e.target.value)
                                onChange({
                                    ...data,
                                    curvePreferences: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                                })
                            }}
                            onBlur={() => {
                                curveFocused.current = false
                                const parsed = curveText.split(",").map((s) => s.trim()).filter(Boolean)
                                setCurveText(parsed.join(", "))
                            }}
                        />
                        <p className="text-xs text-muted-foreground">{t("tls.curvesHelp")}</p>
                    </div>
                    <div className="space-y-2">
                        <Label>{t("tls.masterKeyLog")}</Label>
                        <Input
                            placeholder="/path/to/keylog.txt"
                            value={data.masterKeyLog || ""}
                            onChange={(e) => onChange({ ...data, masterKeyLog: e.target.value })}
                        />
                        <p className="text-xs text-muted-foreground">{t("tls.masterKeyLogHelp")}</p>
                    </div>
        </Disclosure>
    )
}

function ECHSection({ data, onChange }: { data: TLSSettings; onChange: (s: TLSSettings) => void }) {
    const { t } = useTranslation("common")
    return (
        <Disclosure title={t("tls.ech")} summary={data.ech ? t("tls.echConfigured") : t("tls.echOff")} defaultOpen={!!data.ech}>
                    <div className="space-y-2">
                        <Label>{t("tls.echConfig")}</Label>
                        <Textarea
                            placeholder='{"selfKey": [{"privateKey": "...", "config": "..."}]}'
                            value={data.ech || ""}
                            onChange={(e) => onChange({ ...data, ech: e.target.value })}
                            rows={4}
                            className="font-mono text-xs"
                        />
                        <p className="text-xs text-muted-foreground">{t("tls.echHelp")}</p>
                    </div>
        </Disclosure>
    )
}
