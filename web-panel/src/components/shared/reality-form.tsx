import React, { useState, type ReactNode } from "react"
import { Copy } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Disclosure } from "@/components/connection-dialog/section"
import { RealitySettings, REALITY_FINGERPRINTS, REALITY_OK_FINGERPRINTS } from "@/lib/types"
import { generateX25519Keys } from "@/lib/api/nodes"
import { copyToClipboard } from "@/lib/utils"
import { toast } from "@/lib/toast"
import { useTranslation } from "react-i18next"

function CopyButton({ value, label }: { value?: string; label: string }) {
    const { t } = useTranslation("common")
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("reality.copyLabel", { label })}
            disabled={!value}
            onClick={async () => {
                if (!value) return
                await copyToClipboard(value)
                toast.success(t("reality.labelCopied", { label }))
            }}
        >
            <Copy className="h-3.5 w-3.5" />
        </Button>
    )
}

interface RealityFormProps {
    settings?: RealitySettings
    onChange: (settings: RealitySettings) => void
    isInbound?: boolean
    /** Rendered right under the destination and server names they judge. */
    afterServerNames?: ReactNode
}

export function RealityForm({
    settings,
    onChange,
    isInbound = false,
    afterServerNames,
}: RealityFormProps) {
    const data = settings || {}
    const { t } = useTranslation("common")
    const [generating, setGenerating] = useState(false)
    const storedFingerprint = data.fingerprint || "chrome"
    const fingerprintOK = REALITY_OK_FINGERPRINTS.has(storedFingerprint.toLowerCase())
    const listed = REALITY_FINGERPRINTS.find((f) => f.value === storedFingerprint.toLowerCase())
    const fingerprint = listed ? listed.value : storedFingerprint

    // Local text state for ALPN to prevent comma from being eaten during typing
    const [alpnText, setAlpnText] = React.useState(() => (data.alpn || []).join(", "))
    const alpnFocused = React.useRef(false)
    const alpnKey = JSON.stringify(data.alpn || [])
    React.useEffect(() => {
        if (!alpnFocused.current) {
            setAlpnText((data.alpn || []).join(", "))
        }
    }, [alpnKey])

    // Local text state for additional short IDs, same comma-typing trick.
    const [shortIdsText, setShortIdsText] = React.useState(() => (data.shortIds || []).join(", "))
    const shortIdsFocused = React.useRef(false)
    const shortIdsKey = JSON.stringify(data.shortIds || [])
    React.useEffect(() => {
        if (!shortIdsFocused.current) {
            setShortIdsText((data.shortIds || []).join(", "))
        }
    }, [shortIdsKey])

    async function handleGenerateKeys() {
        setGenerating(true)
        try {
            const res = await generateX25519Keys()
            if (res.success && res.data) {
                onChange({
                    ...data,
                    privateKey: res.data.privateKey,
                    publicKey: res.data.publicKey,
                })
                toast.success(t("reality.keysGenerated"))
            } else {
                toast.error(t("reality.keysFailed"))
            }
        } catch {
            toast.error(t("reality.keysFailed"))
        } finally {
            setGenerating(false)
        }
    }

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>{t("reality.dest")}</Label>
                    <Input
                        placeholder="www.google.com:443"
                        value={data.dest || ""}
                        onChange={(e) => onChange({ ...data, dest: e.target.value })}
                    />
                    <p className="text-xs text-muted-foreground">
                        {isInbound
                            ? t("reality.destHelpInbound")
                            : t("reality.destHelpOutbound")}
                    </p>
                </div>
                <div className="space-y-2">
                    <Label>{t("reality.fingerprint")}</Label>
                    <Select
                        value={fingerprint}
                        onValueChange={(v) => onChange({ ...data, fingerprint: v })}
                    >
                        <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                        <SelectContent>
                            {REALITY_FINGERPRINTS.map((f) => (
                                <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
                            ))}
                            {!listed && (
                                <SelectItem value={fingerprint} disabled={!fingerprintOK}>
                                    {fingerprintOK ? fingerprint : t("reality.turnedAway", { fingerprint })}
                                </SelectItem>
                            )}
                        </SelectContent>
                    </Select>
                    <p className={fingerprintOK ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>
                        {fingerprintOK
                            ? isInbound
                                ? t("reality.fpHelpInbound")
                                : t("reality.fpHelpOutbound")
                            : isInbound
                                ? t("reality.fpBadInbound", { fingerprint })
                                : t("reality.fpBadOutbound", { fingerprint })}
                    </p>
                </div>
            </div>

            <div className="space-y-2">
                <Label>{t("reality.serverNames")}</Label>
                <Textarea
                    placeholder="www.google.com&#10;www.microsoft.com"
                    value={(data.serverNames || []).join("\n")}
                    onChange={(e) =>
                        onChange({
                            ...data,
                            serverNames: e.target.value.split("\n").filter(Boolean),
                        })
                    }
                    rows={2}
                />
                <p className="text-xs text-muted-foreground">{t("reality.onePerLine")}</p>
            </div>

            {afterServerNames}

            <div className="space-y-2">
                <div className="flex items-center justify-between">
                    <Label>{t("reality.keyPair")}</Label>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleGenerateKeys}
                        disabled={generating}
                    >
                        {generating ? t("reality.generating") : t("reality.generate")}
                    </Button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="space-y-2">
                        <div className="flex h-8 items-center justify-between">
                            <Label htmlFor="reality-private-key" className="text-xs text-muted-foreground">
                                {isInbound ? t("reality.privateKey") : t("reality.privateKeyOutbound")}
                            </Label>
                            <CopyButton value={data.privateKey} label={t("reality.privateKey")} />
                        </div>
                        <Input
                            id="reality-private-key"
                            placeholder={t("reality.privatePlaceholder")}
                            className="font-mono text-xs"
                            value={data.privateKey || ""}
                            onChange={(e) => onChange({ ...data, privateKey: e.target.value })}
                        />
                        <p className="text-xs text-muted-foreground">{t("reality.privateHelp")}</p>
                    </div>
                    <div className="space-y-2">
                        <div className="flex h-8 items-center justify-between">
                            <Label htmlFor="reality-public-key" className="text-xs text-muted-foreground">{t("reality.publicKey")}</Label>
                            <CopyButton value={data.publicKey} label={t("reality.publicKey")} />
                        </div>
                        <Input
                            id="reality-public-key"
                            placeholder={t("reality.publicPlaceholder")}
                            className="font-mono text-xs"
                            value={data.publicKey || ""}
                            onChange={(e) => onChange({ ...data, publicKey: e.target.value })}
                        />
                        <p className="text-xs text-muted-foreground">{t("reality.publicHelp")}</p>
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                    <Label>Short ID</Label>
                    <Input
                        placeholder={t("reality.shortIdPlaceholder")}
                        value={data.shortId || ""}
                        onChange={(e) => onChange({ ...data, shortId: e.target.value })}
                    />
                </div>
                <div className="space-y-2">
                    <Label>SpiderX</Label>
                    <Input
                        placeholder="/"
                        value={data.spiderX || ""}
                        onChange={(e) => onChange({ ...data, spiderX: e.target.value })}
                    />
                </div>
            </div>

            <div className="space-y-2">
                <Label>{t("reality.extraShortIds")}</Label>
                <Input
                    placeholder={t("reality.extraShortIdsPlaceholder")}
                    value={shortIdsText}
                    onFocus={() => { shortIdsFocused.current = true }}
                    onChange={(e) => {
                        setShortIdsText(e.target.value)
                        onChange({
                            ...data,
                            shortIds: e.target.value.split(",").map((s) => s.trim()).filter(Boolean),
                        })
                    }}
                    onBlur={() => {
                        shortIdsFocused.current = false
                        const parsed = shortIdsText.split(",").map((s) => s.trim()).filter(Boolean)
                        setShortIdsText(parsed.join(", "))
                    }}
                />
                <p className="text-xs text-muted-foreground">{t("reality.extraShortIdsHelp")}</p>
            </div>

            <div className="space-y-2">
                <Label>{t("reality.mldsa")}</Label>
                <Input
                    placeholder={t("reality.mldsaPlaceholder")}
                    value={data.mldsa65Seed || ""}
                    onChange={(e) => onChange({ ...data, mldsa65Seed: e.target.value })}
                />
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
                <p className="text-xs text-muted-foreground">{t("reality.alpnHelp")}</p>
            </div>

            <div className="flex items-center justify-between">
                <div>
                    <Label>{t("reality.show")}</Label>
                    <p className="text-xs text-muted-foreground">{t("reality.showHelp")}</p>
                </div>
                <Switch
                    checked={data.show ?? false}
                    onCheckedChange={(checked) => onChange({ ...data, show: checked })}
                />
            </div>

            {isInbound && <AdvancedRealitySection data={data} onChange={onChange} />}
        </div>
    )
}

function AdvancedRealitySection({ data, onChange }: { data: RealitySettings; onChange: (s: RealitySettings) => void }) {
    const { t } = useTranslation("common")
    return (
        <Disclosure title={t("reality.advanced")} summary={t("reality.advancedSummary")}>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <Label>{t("reality.minClient")}</Label>
                            <Input
                                placeholder="x.y.z"
                                value={data.minClientVer || ""}
                                onChange={(e) => onChange({ ...data, minClientVer: e.target.value })}
                            />
                            <p className="text-xs text-muted-foreground">
                                {t("reality.minClientHelp")}
                            </p>
                        </div>
                        <div className="space-y-2">
                            <Label>{t("reality.maxClient")}</Label>
                            <Input
                                placeholder="x.y.z"
                                value={data.maxClientVer || ""}
                                onChange={(e) => onChange({ ...data, maxClientVer: e.target.value })}
                            />
                        </div>
                    </div>
                    <div className="space-y-2">
                        <Label>{t("reality.maxTimeDiff")}</Label>
                        <Input
                            type="number"
                            placeholder="0"
                            value={data.maxTimeDiff ?? ""}
                            onChange={(e) => onChange({ ...data, maxTimeDiff: parseInt(e.target.value) || 0 })}
                        />
                        <p className="text-xs text-muted-foreground">{t("reality.maxTimeDiffHelp")}</p>
                    </div>
                    <div className="space-y-2">
                        <Label>{t("reality.masterKeyLog")}</Label>
                        <Input
                            placeholder="/path/to/keylog.txt"
                            value={data.masterKeyLog || ""}
                            onChange={(e) => onChange({ ...data, masterKeyLog: e.target.value })}
                        />
                        <p className="text-xs text-muted-foreground">{t("reality.masterKeyLogHelp")}</p>
                    </div>
        </Disclosure>
    )
}
