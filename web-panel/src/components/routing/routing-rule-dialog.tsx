import { useState, useEffect, useMemo } from "react"
import { ResponsiveDialog } from "@/components/ui/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Badge } from "@/components/ui/badge"
import { Textarea } from "@/components/ui/textarea"
import {
    DropdownMenu,
    DropdownMenuTrigger,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover"
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import { Trans, useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { toast } from "@/lib/toast"
import { HiOutlinePlus, HiX, HiOutlineExclamation, HiChevronDown, HiOutlineInformationCircle } from "react-icons/hi"
import { ArrayInput, InboundTagInput, TagList } from "@/components/ui/tag-input"
import { PRESET_RULE_TAGS } from "@/components/routing/routing-settings-card"
import { BalancingRuleDialog, strategyName } from "@/components/routing/balancing-rule-dialog"
import type { RoutingRule, DomainMatcher, Outbound, Inbound, BalancingRule, ReverseTunnelTarget } from "@/lib/types"

const DOMAIN_TYPES = ["domain", "full", "plain", "regex"] as const

const GEOIP_PRESETS = [
    { value: "geoip:private", key: "private" },
    { value: "geoip:cn", key: "cn" },
    { value: "geoip:ir", key: "ir" },
    { value: "geoip:ru", key: "ru" },
] as const

const GEOSITE_PRESETS = [
    { value: "geosite:google", key: "google" },
    { value: "geosite:youtube", key: "youtube" },
    { value: "geosite:facebook", key: "facebook" },
    { value: "geosite:twitter", key: "twitter" },
    { value: "geosite:telegram", key: "telegram" },
    { value: "geosite:category-ads-all", key: "ads" },
    { value: "geosite:cn", key: "cn" },
    { value: "geosite:ir", key: "ir" },
] as const

const PROTOCOL_OPTIONS = [
    { value: "http", label: "HTTP" },
    { value: "tls", label: "TLS" },
    { value: "bittorrent", label: "BitTorrent" },
    { value: "quic", label: "QUIC" },
] as const

const NETWORK_OPTIONS = [
    { value: "tcp", label: "TCP" },
    { value: "udp", label: "UDP" },
    { value: "tcp,udp", label: "TCP & UDP" },
] as const

// ─── Validation Helpers ───────────────────────────────────
const RULE_TAG_RE = /^[a-zA-Z0-9_:.-]+$/

function isValidPort(s: string): boolean {
    s = s.trim()
    if (s.includes("-")) {
        const [a, b] = s.split("-", 2)
        const from = Number(a?.trim())
        const to = Number(b?.trim())
        return Number.isInteger(from) && Number.isInteger(to) && from >= 1 && from <= 65535 && to >= 1 && to <= 65535 && from <= to
    }
    const n = Number(s)
    return Number.isInteger(n) && n >= 1 && n <= 65535
}

// Accepts geoip:CC, ext:file:tag, ext-ip:file:tag, or a CIDR / bare IP.
function isValidCIDROrGeoIP(s: string): boolean {
    s = s.trim()
    if (!s) return false
    if (s.startsWith("geoip:")) return s.length > 6
    if (s.startsWith("ext:") || s.startsWith("ext-ip:")) return s.includes(":", 4)

    // Optional /prefix
    let host = s
    let prefix: number | null = null
    const slash = s.lastIndexOf("/")
    if (slash !== -1) {
        host = s.slice(0, slash)
        const p = Number(s.slice(slash + 1))
        if (!Number.isInteger(p) || p < 0) return false
        prefix = p
    }

    // IPv6 (very loose): contains ":" — bound prefix at 128.
    if (host.includes(":")) {
        if (prefix !== null && prefix > 128) return false
        return /^[0-9a-fA-F:]+$/.test(host)
    }
    // IPv4
    const parts = host.split(".")
    if (parts.length !== 4) return false
    for (const p of parts) {
        if (!/^\d{1,3}$/.test(p)) return false
        const n = Number(p)
        if (n < 0 || n > 255) return false
    }
    if (prefix !== null && prefix > 32) return false
    return true
}

const GEOIP_PREFIXES = ["geoip:", "ext:", "ext-ip:"] as const
function splitGeoIPCIDR(items: string[]): { geoip: string[]; ipcidr: string[] } {
    const geoip: string[] = []
    const ipcidr: string[] = []
    for (const raw of items) {
        const v = raw.trim()
        if (!v) continue
        if (GEOIP_PREFIXES.some(p => v.startsWith(p))) geoip.push(v)
        else ipcidr.push(v)
    }
    return { geoip, ipcidr }
}

// ─── Conditions ───────────────────────────────────────────
// xray rejects a rule with no matcher (BuildCondition: "this rule has no
// effective fields"), so matchers are added one at a time rather than kept
// as thirteen permanently-empty fields.
type ConditionKey =
    | "domain" | "ip" | "port" | "network" | "protocol" | "attr"
    | "inbound" | "user" | "srcip" | "srcport" | "proc" | "localip" | "localport"
    | "vlessroute"

interface ConditionSpec {
    key: ConditionKey
    scope: "destination" | "source"
}

const CONDITIONS: ConditionSpec[] = [
    { key: "domain", scope: "destination" },
    { key: "ip", scope: "destination" },
    { key: "port", scope: "destination" },
    { key: "network", scope: "destination" },
    { key: "protocol", scope: "destination" },
    { key: "attr", scope: "destination" },
    { key: "inbound", scope: "source" },
    { key: "user", scope: "source" },
    { key: "srcip", scope: "source" },
    { key: "srcport", scope: "source" },
    { key: "proc", scope: "source" },
    { key: "localip", scope: "source" },
    { key: "localport", scope: "source" },
    { key: "vlessroute", scope: "source" },
]

function conditionLabel(key: ConditionKey): string {
    return i18n.t(`routing:ruleDialog.conditions.${key}.label`)
}

function conditionExample(key: ConditionKey): string {
    return i18n.t(`routing:ruleDialog.conditions.${key}.example`)
}

// Which rule fields each condition owns — used to detect and to clear it.
const CONDITION_FIELDS: Record<ConditionKey, (keyof RoutingRule)[]> = {
    domain: ["domain_rules"],
    ip: ["geoip_rules", "ipcidr_rules"],
    port: ["port_rules"],
    network: ["network_rules"],
    protocol: ["protocol_rules"],
    attr: ["attributes"],
    inbound: ["inbound_tags"],
    user: ["user_emails"],
    srcip: ["source_ips"],
    srcport: ["source_ports"],
    proc: ["process_names"],
    localip: ["local_ips"],
    localport: ["local_ports"],
    vlessroute: ["vless_routes"],
}

function conditionHasData(key: ConditionKey, data: Partial<RoutingRule>): boolean {
    return CONDITION_FIELDS[key].some(field => {
        const v = data[field]
        if (Array.isArray(v)) return v.length > 0
        if (v && typeof v === "object") return Object.keys(v).length > 0
        return false
    })
}

// Preset-owned rules are regenerated by the Presets pane; editing one here
// detaches it from the preset that manages it.
function presetOwnerLabel(ruleTag: string | undefined): string | null {
    if (!ruleTag || !PRESET_RULE_TAGS.has(ruleTag)) return null
    if (ruleTag.startsWith("preset:block")) return i18n.t("routing:ruleDialog.presetOwner.block")
    if (ruleTag.startsWith("preset:direct")) return i18n.t("routing:ruleDialog.presetOwner.direct")
    if (ruleTag.startsWith("preset:ipv4")) return i18n.t("routing:ruleDialog.presetOwner.ipv4")
    if (ruleTag.startsWith("preset:warp")) return "WARP"
    return i18n.t("routing:ruleDialog.presetOwner.preset")
}

interface RoutingRuleDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    rule: RoutingRule | null
    nodeId: number
    outbounds: Outbound[]
    /** Reverse tunnels portalled on this node: targets that exist only at runtime. */
    tunnels?: ReverseTunnelTarget[]
    inbounds: Inbound[]
    balancingRules: BalancingRule[]
    onSave: (data: Partial<RoutingRule>) => Promise<void>
    mode: "create" | "edit"
    /** Rules on this node in evaluation order — powers the position hint. */
    siblingRules?: RoutingRule[]
    /** Called after a balancer is created from inside this dialog. */
    onBalancerCreated?: () => void
    /** Opens the Presets pane for a preset-owned rule. */
    onOpenPresets?: () => void
}

const emptyRule: Partial<RoutingRule> = {
    rule_tag: "",
    remark: "",
    priority: 0,
    enabled: true,
    outbound_tag: "",
    balancing_tag: "",
    domain_rules: [],
    geoip_rules: [],
    ipcidr_rules: [],
    port_rules: [],
    network_rules: [],
    protocol_rules: [],
    inbound_tags: [],
    user_emails: [],
    source_ips: [],
    source_ports: [],
    attributes: {},
    process_names: [],
    local_ips: [],
    local_ports: [],
    vless_routes: [],
    webhook_url: "",
    webhook_deduplication: 0,
    webhook_headers: {},
}

export function RoutingRuleDialog({
    open,
    onOpenChange,
    rule,
    nodeId,
    outbounds,
    tunnels = [],
    inbounds,
    balancingRules,
    onSave,
    mode,
    siblingRules = [],
    onBalancerCreated,
    onOpenPresets,
}: RoutingRuleDialogProps) {
    const { t } = useTranslation("routing")
    const [formData, setFormData] = useState<Partial<RoutingRule>>(emptyRule)
    const [isSaving, setIsSaving] = useState(false)
    const [activeConditions, setActiveConditions] = useState<ConditionKey[]>([])
    const [targetKind, setTargetKind] = useState<"outbound" | "balancer">("outbound")
    const [showJson, setShowJson] = useState(false)
    const [balancerDialogOpen, setBalancerDialogOpen] = useState(false)

    // Initialize form data
    useEffect(() => {
        if (!open) return
        setShowJson(false)
        if (mode === "edit" && rule) {
            // BE stores GeoIP and IP CIDR separately; the dialog presents
            // them as a single combined list. Merge on load (dedupe).
            const combinedIPs = Array.from(new Set([
                ...(rule.geoip_rules || []),
                ...(rule.ipcidr_rules || []),
            ]))
            const next: Partial<RoutingRule> = {
                ...rule,
                domain_rules: rule.domain_rules || [],
                geoip_rules: combinedIPs,
                ipcidr_rules: [], // owned by combined display until save
                port_rules: rule.port_rules || [],
                network_rules: rule.network_rules || [],
                protocol_rules: rule.protocol_rules || [],
                inbound_tags: rule.inbound_tags || [],
                user_emails: rule.user_emails || [],
                source_ips: rule.source_ips || [],
                source_ports: rule.source_ports || [],
                attributes: rule.attributes || {},
                process_names: rule.process_names || [],
                local_ips: rule.local_ips || [],
                local_ports: rule.local_ports || [],
                vless_routes: rule.vless_routes || [],
                webhook_url: rule.webhook_url || "",
                webhook_deduplication: rule.webhook_deduplication || 0,
                webhook_headers: rule.webhook_headers || {},
            }
            setFormData(next)
            setActiveConditions(CONDITIONS.filter(c => conditionHasData(c.key, next)).map(c => c.key))
            setTargetKind(rule.balancing_tag ? "balancer" : "outbound")
        } else {
            setFormData({ ...emptyRule, node_id: nodeId })
            setActiveConditions([])
            setTargetKind("outbound")
        }
    }, [open, mode, rule, nodeId])

    const updateField = <K extends keyof RoutingRule>(key: K, value: RoutingRule[K]) => {
        setFormData((prev) => ({ ...prev, [key]: value }))
    }

    // Domain rules helpers
    const addDomainRule = (type: DomainMatcher["type"], value: string) => {
        if (!value.trim()) return
        const newRule: DomainMatcher = { type, value: value.trim() }
        updateField("domain_rules", [...(formData.domain_rules || []), newRule])
    }

    const removeDomainRule = (index: number) => {
        const updated = [...(formData.domain_rules || [])]
        updated.splice(index, 1)
        updateField("domain_rules", updated)
    }

    // Array field helpers with validation
    const addToArray = (field: keyof RoutingRule, value: string) => {
        const v = value.trim()
        if (!v) return

        // Field-specific validation
        if (field === "port_rules" || field === "source_ports" || field === "local_ports" || field === "vless_routes") {
            if (!isValidPort(v)) {
                toast.error(t("ruleDialog.invalidPort", { value: v }))
                return
            }
        }
        if (field === "geoip_rules" || field === "source_ips" || field === "local_ips") {
            if (!isValidCIDROrGeoIP(v)) {
                toast.error(t("ruleDialog.invalidIP", { value: v }))
                return
            }
        }
        if (field === "user_emails") {
            // Light email check — BE accepts arbitrary user identifiers but reject empty.
            if (!v.includes("@")) {
                toast.error(t("ruleDialog.invalidEmail", { value: v }))
                return
            }
        }

        const current = (formData[field] as string[]) || []
        if (!current.includes(v)) {
            updateField(field, [...current, v] as never)
        }
    }

    const removeFromArray = (field: keyof RoutingRule, index: number) => {
        const current = [...((formData[field] as string[]) || [])]
        current.splice(index, 1)
        updateField(field, current as never)
    }

    const addCondition = (key: ConditionKey) => {
        setActiveConditions(prev => (prev.includes(key) ? prev : [...prev, key]))
    }

    const removeCondition = (key: ConditionKey) => {
        setActiveConditions(prev => prev.filter(k => k !== key))
        setFormData(prev => {
            const next = { ...prev }
            for (const field of CONDITION_FIELDS[key]) {
                if (field === "attributes") next.attributes = {}
                else (next[field] as unknown as string[]) = []
            }
            return next
        })
    }

    const matcherCount = activeConditions.filter(k => conditionHasData(k, formData)).length

    const targetTag = targetKind === "balancer" ? formData.balancing_tag : formData.outbound_tag
    const selectedBalancer = balancingRules.find(b => b.tag === formData.balancing_tag)

    const tunnelTarget = targetKind === "outbound" ? tunnels.find(tn => tn.tag === formData.outbound_tag) : undefined

    // Dangling target: the rule points at something that no longer exists on the node.
    const danglingTarget =
        targetKind === "outbound"
            ? Boolean(formData.outbound_tag) && !outbounds.some(o => o.tag === formData.outbound_tag) && !tunnelTarget
            : Boolean(formData.balancing_tag) && !selectedBalancer

    const invalidReason = (() => {
        const tag = formData.rule_tag?.trim() || ""
        if (!tag) return t("ruleDialog.invalidNoTag")
        if (!RULE_TAG_RE.test(tag)) return t("balancerDialog.invalidTagChars")
        if (!targetTag) return targetKind === "balancer" ? t("ruleDialog.invalidNoBalancer") : t("ruleDialog.invalidNoOutbound")
        if (matcherCount === 0) return t("ruleDialog.invalidNoCondition")
        return null
    })()

    const presetOwner = presetOwnerLabel(rule?.rule_tag)

    // Position in evaluation order — rules are matched top-down, so a rule's
    // meaning depends on what sits above it.
    const position = useMemo(() => {
        if (mode !== "edit" || !rule) return null
        const index = siblingRules.findIndex(r => r.id === rule.id)
        if (index < 0) return null
        return { index, total: siblingRules.length, before: siblingRules.slice(0, index).map(r => r.rule_tag) }
    }, [mode, rule, siblingRules])

    const handleSave = async () => {
        if (invalidReason) {
            toast.error(invalidReason)
            return
        }
        const tag = formData.rule_tag!.trim()

        // Split combined IP list into geoip vs cidr fields the BE expects.
        const { geoip, ipcidr } = splitGeoIPCIDR(formData.geoip_rules || [])
        const payload: Partial<RoutingRule> = {
            ...formData,
            rule_tag: tag,
            geoip_rules: geoip,
            ipcidr_rules: ipcidr,
            // Outbound and balancer are mutually exclusive at the BE.
            outbound_tag: targetKind === "outbound" ? formData.outbound_tag || "" : "",
            balancing_tag: targetKind === "balancer" ? formData.balancing_tag || "" : "",
        }

        // Strip server-managed identity fields so a stale dialog state cannot
        // race with the URL id and so the BE sees a clean payload.
        if (mode === "create") {
            delete payload.id
            delete payload.node_id
        }
        delete payload.created_at
        delete payload.updated_at

        try {
            setIsSaving(true)
            await onSave(payload)
            onOpenChange(false)
        } catch {
            toast.error(t("ruleDialog.saveFailed"))
        } finally {
            setIsSaving(false)
        }
    }

    const availableConditions = CONDITIONS.filter(c => !activeConditions.includes(c.key))

    return (
        <>
            <ResponsiveDialog
                open={open}
                onOpenChange={onOpenChange}
                title={mode === "create" ? t("ruleDialog.titleAdd") : t("ruleDialog.titleEdit")}
                description={t("ruleDialog.description")}
                onSave={handleSave}
                saveLabel={isSaving ? t("common.saving") : mode === "create" ? t("ruleDialog.addRule") : t("common.saveChanges")}
                saveDisabled={isSaving || Boolean(invalidReason)}
                headerExtra={
                    presetOwner ? (
                        <Popover>
                            <PopoverTrigger asChild>
                                <button
                                    type="button"
                                    className="inline-flex items-center gap-1.5 h-6 px-2 rounded-md text-[12.5px] border border-amber-500/35 bg-amber-500/[0.08] text-amber-300 hover:bg-amber-500/[0.14]"
                                >
                                    <HiOutlineExclamation className="w-3.5 h-3.5" />
                                    {t("ruleDialog.presetBadge", { owner: presetOwner })}
                                    <HiChevronDown className="w-3 h-3 opacity-70" />
                                </button>
                            </PopoverTrigger>
                            <PopoverContent align="end" className="w-[300px] border-amber-500/30">
                                <p className="text-[13px] leading-relaxed text-amber-200">
                                    <Trans
                                        t={t}
                                        i18nKey="ruleDialog.presetOwned"
                                        values={{ owner: presetOwner }}
                                        components={{ b: <b /> }}
                                    />
                                </p>
                                {onOpenPresets && (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="mt-3 h-7 text-xs"
                                        onClick={() => {
                                            onOpenChange(false)
                                            onOpenPresets()
                                        }}
                                    >
                                        {t("ruleDialog.openPreset")}
                                    </Button>
                                )}
                            </PopoverContent>
                        </Popover>
                    ) : undefined
                }
                footerNote={
                    invalidReason ? (
                        <span className="text-amber-400">{invalidReason}</span>
                    ) : position ? (
                        <>
                            {t("ruleDialog.positionOf", { index: position.index + 1, total: position.total })}
                            {position.before.length > 0 && (
                                <> · {t("ruleDialog.evaluatedAfter")} <span className="font-mono" dir="ltr">{position.before.join(", ")}</span></>
                            )}
                        </>
                    ) : (
                        <>{t("ruleDialog.newRuleNote")}</>
                    )
                }
            >
                {/* ═══ Identity ═══ */}
                <div className="space-y-3">
                    <SectionLabel>{t("ruleDialog.identity")}</SectionLabel>
                    <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-4 sm:items-start">
                        <div className="space-y-2">
                            <Label>{t("ruleDialog.ruleTag")} <span className="text-red-400">*</span></Label>
                            <Input
                                className="font-mono"
                                placeholder="block-ads"
                                value={formData.rule_tag || ""}
                                onChange={(e) => updateField("rule_tag", e.target.value)}
                            />
                            <p className="text-[12px] text-muted-foreground">
                                <Trans t={t} i18nKey="ruleDialog.tagHint" components={{ mono: <span className="font-mono" dir="ltr" /> }} />
                                {position && <> {t("ruleDialog.dragToReorder")}</>}
                            </p>
                        </div>
                        <div className="space-y-2">
                            <Label>{t("ruleDialog.isActive")}</Label>
                            <div className="flex items-center gap-3 h-9">
                                <Switch
                                    checked={formData.enabled ?? true}
                                    onCheckedChange={(c) => updateField("enabled", c)}
                                />
                                <span className="text-sm">{(formData.enabled ?? true) ? t("common.enabled") : t("common.disabled")}</span>
                            </div>
                        </div>
                    </div>
                    <div className="space-y-2">
                        <Label>{t("ruleDialog.remark")}</Label>
                        <Input
                            placeholder={t("ruleDialog.remarkPlaceholder")}
                            value={formData.remark || ""}
                            onChange={(e) => updateField("remark", e.target.value)}
                        />
                    </div>
                </div>

                {/* ═══ Send to ═══ */}
                <div className="space-y-3">
                    <SectionLabel right={t("ruleDialog.required")}>{t("ruleDialog.sendTo")}</SectionLabel>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <TargetCard
                            active={targetKind === "outbound"}
                            title={t("ruleDialog.targetOutbound")}
                            subtitle={t("ruleDialog.targetOutboundHint")}
                            onSelect={() => {
                                setTargetKind("outbound")
                                setFormData(prev => ({ ...prev, balancing_tag: "" }))
                            }}
                        >
                            <Select
                                value={formData.outbound_tag || "__none"}
                                onValueChange={(v) => updateField("outbound_tag", v === "__none" ? "" : v)}
                            >
                                <SelectTrigger className="w-full min-w-0 [&_[data-slot=select-value]]:min-w-0">
                                    <SelectValue placeholder={t("ruleDialog.selectOutbound")} />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="__none">{t("ruleDialog.selectOutbound")}</SelectItem>
                                    {outbounds.map((o) => (
                                        // Managed rows have no id of their own, so the tag is the key.
                                        <SelectItem key={o.managed ? `managed:${o.tag}` : o.id} value={o.tag}>
                                            <span className="font-mono">{o.tag}</span>
                                            <span className="text-muted-foreground">
                                                {" "}
                                                ({o.managed && o.remark ? o.remark : o.protocol})
                                            </span>
                                        </SelectItem>
                                    ))}
                                    {tunnels.length > 0 && (
                                        <SelectGroup>
                                            <SelectLabel>{t("ruleDialog.reverseTunnels")}</SelectLabel>
                                            {tunnels.map((tn) => (
                                                <SelectItem key={`rvs-${tn.id}`} value={tn.tag} className="[&>span:last-child]:min-w-0">
                                                    <span className="truncate">
                                                        <span className="font-mono">{tn.tag}</span>
                                                        <span className="text-muted-foreground"> ({tn.name})</span>
                                                    </span>
                                                </SelectItem>
                                            ))}
                                        </SelectGroup>
                                    )}
                                </SelectContent>
                            </Select>
                        </TargetCard>

                        <TargetCard
                            active={targetKind === "balancer"}
                            title={t("ruleDialog.targetBalancer")}
                            subtitle={t("ruleDialog.targetBalancerHint")}
                            onSelect={() => {
                                setTargetKind("balancer")
                                setFormData(prev => ({ ...prev, outbound_tag: "" }))
                            }}
                        >
                            {balancingRules.length === 0 ? (
                                <div className="rounded-lg border border-dashed border-white/10 p-3 text-center">
                                    <p className="text-xs text-muted-foreground mb-2">{t("ruleDialog.noBalancers")}</p>
                                    <Button
                                        variant="success"
                                        size="sm"
                                        className="h-7 text-xs"
                                        onClick={() => setBalancerDialogOpen(true)}
                                    >
                                        <HiOutlinePlus className="w-3.5 h-3.5 me-1" />
                                        {t("ruleDialog.createBalancer")}
                                    </Button>
                                </div>
                            ) : (
                                <>
                                    <Select
                                        value={formData.balancing_tag || "__none"}
                                        onValueChange={(v) => updateField("balancing_tag", v === "__none" ? "" : v)}
                                    >
                                        <SelectTrigger>
                                            <SelectValue placeholder={t("ruleDialog.selectBalancer")} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="__none">{t("ruleDialog.selectBalancer")}</SelectItem>
                                            {balancingRules.map((b) => (
                                                <SelectItem key={b.id} value={b.tag}>
                                                    <span className="font-mono">{b.tag}</span>
                                                    <span className="text-muted-foreground"> ({b.strategy})</span>
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    {selectedBalancer && (
                                        <div className="flex flex-wrap items-center gap-1.5 mt-2">
                                            <Badge variant="outline" className="text-[11.5px] text-emerald-300 border-emerald-500/30 bg-emerald-500/[0.08]">
                                                {strategyName(selectedBalancer.strategy).toLowerCase()}
                                            </Badge>
                                            <Badge variant="outline" className="text-[11.5px]">
                                                {t("common.outboundCount", { count: selectedBalancer.outbound_selectors.length })}
                                            </Badge>
                                            {selectedBalancer.fallback_tag && (
                                                <Badge variant="outline" className="text-[11.5px]">
                                                    {t("balancerDialog.fallbackShort")} <span className="font-mono ms-1" dir="ltr">{selectedBalancer.fallback_tag}</span>
                                                </Badge>
                                            )}
                                        </div>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => setBalancerDialogOpen(true)}
                                        className="text-[12px] text-muted-foreground underline underline-offset-2 mt-2 hover:text-foreground"
                                    >
                                        {t("ruleDialog.createAnotherBalancer")}
                                    </button>
                                </>
                            )}
                        </TargetCard>
                    </div>
                    {tunnelTarget && (
                        <div className="flex gap-2 items-start rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-[13px] text-muted-foreground">
                            <HiOutlineInformationCircle className="w-4 h-4 shrink-0 mt-0.5" />
                            <div>
                                <Trans
                                    t={t}
                                    i18nKey="ruleDialog.tunnelNotice"
                                    values={{ name: tunnelTarget.name }}
                                    components={{ name: <span className="font-medium text-foreground" /> }}
                                />
                            </div>
                        </div>
                    )}
                    {danglingTarget && (
                        <div className="flex gap-2 items-start rounded-lg border border-red-500/30 bg-red-500/[0.07] px-3 py-2 text-[13px] text-red-200">
                            <HiOutlineExclamation className="w-4 h-4 shrink-0 mt-0.5" />
                            <div>
                                <Trans
                                    t={t}
                                    i18nKey={targetKind === "balancer" ? "ruleDialog.danglingBalancer" : "ruleDialog.danglingOutbound"}
                                    values={{ tag: targetTag }}
                                    components={{ mono: <span className="font-mono" dir="ltr" /> }}
                                />
                            </div>
                        </div>
                    )}
                </div>

                {/* ═══ When ═══ */}
                <div className="space-y-3">
                    <div className="flex items-center gap-2">
                        <SectionLabel right={matcherCount > 0 ? t("ruleDialog.conditionCount", { count: matcherCount }) : t("ruleDialog.atLeastOneCondition")}>
                            {t("ruleDialog.when")}
                        </SectionLabel>
                        <ConditionMenu options={availableConditions} onPick={addCondition} />
                    </div>

                    {activeConditions.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-white/10 p-5 text-center">
                            <p className="text-[14px] font-semibold mb-1">{t("ruleDialog.noConditions")}</p>
                            <p className="text-xs text-muted-foreground mb-3">
                                {t("ruleDialog.noConditionsHint")}
                                <br />{t("ruleDialog.startWith")}
                            </p>
                            <div className="flex flex-wrap gap-1.5 justify-center">
                                {(["domain", "ip", "inbound", "port", "protocol"] as ConditionKey[]).map(k => (
                                    <Button key={k} variant="outline" size="sm" className="h-7 text-xs" onClick={() => addCondition(k)}>
                                        {conditionLabel(k)}
                                    </Button>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-2.5">
                            {activeConditions.map(key => {
                                const spec = CONDITIONS.find(c => c.key === key)!
                                return (
                                    <ConditionCard key={key} spec={spec} onRemove={() => removeCondition(key)}>
                                        {key === "domain" && (
                                            <div className="space-y-2">
                                                <DomainInput onAdd={addDomainRule} />
                                                <div className="flex flex-wrap gap-1">
                                                    {GEOSITE_PRESETS.map((preset) => (
                                                        <Button
                                                            key={preset.value}
                                                            type="button"
                                                            variant="outline"
                                                            size="sm"
                                                            className="text-xs h-9 md:h-7"
                                                            onClick={() => addDomainRule("plain", preset.value)}
                                                        >
                                                            + {t(`ruleDialog.geosite.${preset.key}`)}
                                                        </Button>
                                                    ))}
                                                </div>
                                                {(formData.domain_rules?.length || 0) > 0 && (
                                                    <div className="flex flex-wrap gap-1 mt-2">
                                                        {formData.domain_rules?.map((d, i) => (
                                                            <Badge key={i} variant="secondary" className="gap-1">
                                                                <span className="text-xs opacity-60">{d.type}:</span>
                                                                {d.value}
                                                                <button onClick={() => removeDomainRule(i)} className="ms-1 p-1 -me-1 rounded hover:bg-destructive/20 hover:text-red-500">
                                                                    <HiX className="w-3 h-3" />
                                                                </button>
                                                            </Badge>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {key === "ip" && (
                                            <div className="space-y-2">
                                                <ArrayInput
                                                    placeholder={t("ruleDialog.ipPlaceholder")}
                                                    onAdd={(v) => addToArray("geoip_rules", v)}
                                                />
                                                <div className="flex flex-wrap gap-1">
                                                    {GEOIP_PRESETS.map((preset) => (
                                                        <Button
                                                            key={preset.value}
                                                            type="button"
                                                            variant="outline"
                                                            size="sm"
                                                            className="text-xs h-9 md:h-7"
                                                            onClick={() => addToArray("geoip_rules", preset.value)}
                                                        >
                                                            + {t(`ruleDialog.geoip.${preset.key}`)}
                                                        </Button>
                                                    ))}
                                                </div>
                                                <TagList items={formData.geoip_rules || []} onRemove={(i) => removeFromArray("geoip_rules", i)} />
                                            </div>
                                        )}

                                        {key === "port" && (
                                            <div className="space-y-2">
                                                <ArrayInput placeholder="80, 443, 8000-9000" onAdd={(v) => addToArray("port_rules", v)} />
                                                <TagList items={formData.port_rules || []} onRemove={(i) => removeFromArray("port_rules", i)} />
                                            </div>
                                        )}

                                        {key === "network" && (
                                            <div className="flex flex-wrap gap-1">
                                                {NETWORK_OPTIONS.map((n) => (
                                                    <Button
                                                        key={n.value}
                                                        type="button"
                                                        variant={formData.network_rules?.includes(n.value) ? "default" : "outline"}
                                                        size="sm"
                                                        className="text-xs h-9 md:h-7"
                                                        onClick={() => {
                                                            const current = formData.network_rules || []
                                                            if (current.includes(n.value)) {
                                                                // Deselect
                                                                updateField("network_rules", current.filter((x) => x !== n.value))
                                                            } else if (n.value === "tcp,udp") {
                                                                // "TCP & UDP" replaces individual selections
                                                                updateField("network_rules", ["tcp,udp"])
                                                            } else {
                                                                // Individual selection clears "tcp,udp" composite
                                                                const filtered = current.filter((x) => x !== "tcp,udp")
                                                                updateField("network_rules", [...filtered, n.value])
                                                            }
                                                        }}
                                                    >
                                                        {n.label}
                                                    </Button>
                                                ))}
                                            </div>
                                        )}

                                        {key === "protocol" && (
                                            <div className="flex flex-wrap gap-1">
                                                {PROTOCOL_OPTIONS.map((p) => (
                                                    <Button
                                                        key={p.value}
                                                        type="button"
                                                        variant={formData.protocol_rules?.includes(p.value) ? "default" : "outline"}
                                                        size="sm"
                                                        className="text-xs h-9 md:h-7"
                                                        onClick={() => {
                                                            const current = formData.protocol_rules || []
                                                            if (current.includes(p.value)) {
                                                                updateField("protocol_rules", current.filter((x) => x !== p.value))
                                                            } else {
                                                                updateField("protocol_rules", [...current, p.value])
                                                            }
                                                        }}
                                                    >
                                                        {p.label}
                                                    </Button>
                                                ))}
                                            </div>
                                        )}

                                        {key === "attr" && (
                                            <AttributeInput
                                                attributes={formData.attributes || {}}
                                                onChange={(next) => setFormData(prev => ({ ...prev, attributes: next }))}
                                            />
                                        )}

                                        {key === "inbound" && (
                                            <div className="space-y-2">
                                                <InboundTagInput
                                                    suggestions={inbounds.map((i) => ({ tag: i.tag, label: `${i.tag} (${i.protocol}:${i.port})` }))}
                                                    selected={formData.inbound_tags || []}
                                                    onAdd={(v) => addToArray("inbound_tags", v)}
                                                    onRemove={(i) => removeFromArray("inbound_tags", i)}
                                                />
                                                <p className="text-[12px] text-muted-foreground">
                                                    <Trans t={t} i18nKey="ruleDialog.inboundHint" components={{ code: <code dir="ltr" /> }} />
                                                </p>
                                            </div>
                                        )}

                                        {key === "user" && (
                                            <div className="space-y-2">
                                                <ArrayInput placeholder="user@example.com" onAdd={(v) => addToArray("user_emails", v)} />
                                                <TagList items={formData.user_emails || []} onRemove={(i) => removeFromArray("user_emails", i)} />
                                            </div>
                                        )}

                                        {key === "srcip" && (
                                            <div className="space-y-2">
                                                <ArrayInput placeholder="10.0.0.0/8" onAdd={(v) => addToArray("source_ips", v)} />
                                                <TagList items={formData.source_ips || []} onRemove={(i) => removeFromArray("source_ips", i)} />
                                            </div>
                                        )}

                                        {key === "srcport" && (
                                            <div className="space-y-2">
                                                <ArrayInput placeholder="1024-65535" onAdd={(v) => addToArray("source_ports", v)} />
                                                <TagList items={formData.source_ports || []} onRemove={(i) => removeFromArray("source_ports", i)} />
                                            </div>
                                        )}

                                        {key === "proc" && (
                                            <div className="space-y-2">
                                                <ArrayInput placeholder={t("ruleDialog.processPlaceholder")} onAdd={(v) => addToArray("process_names", v)} />
                                                <TagList items={formData.process_names || []} onRemove={(i) => removeFromArray("process_names", i)} />
                                            </div>
                                        )}

                                        {key === "localip" && (
                                            <div className="space-y-2">
                                                <ArrayInput placeholder={t("ruleDialog.localIpPlaceholder")} onAdd={(v) => addToArray("local_ips", v)} />
                                                <TagList items={formData.local_ips || []} onRemove={(i) => removeFromArray("local_ips", i)} />
                                            </div>
                                        )}

                                        {key === "localport" && (
                                            <div className="space-y-2">
                                                <ArrayInput placeholder="80, 443, 1000-2000" onAdd={(v) => addToArray("local_ports", v)} />
                                                <TagList items={formData.local_ports || []} onRemove={(i) => removeFromArray("local_ports", i)} />
                                            </div>
                                        )}

                                        {key === "vlessroute" && (
                                            <div className="space-y-2">
                                                <ArrayInput placeholder="443, 8443" onAdd={(v) => addToArray("vless_routes", v)} />
                                                <TagList items={formData.vless_routes || []} onRemove={(i) => removeFromArray("vless_routes", i)} />
                                                <p className="text-[12px] text-muted-foreground">
                                                    {t("ruleDialog.vlessRouteHint")}
                                                </p>
                                            </div>
                                        )}
                                    </ConditionCard>
                                )
                            })}
                        </div>
                    )}
                </div>

                {/* ═══ Notify ═══ */}
                <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-3 space-y-2.5">
                    <div>
                        <p className="text-[11.5px] uppercase tracking-[0.12em] text-muted-foreground/70">{t("ruleDialog.notify")}</p>
                        <p className="text-[12px] text-muted-foreground mt-0.5">
                            {t("ruleDialog.notifyHint")}
                        </p>
                    </div>
                    <Input
                        placeholder="https://hooks.example.com/xray"
                        dir="ltr"
                        value={formData.webhook_url || ""}
                        onChange={(e) => updateField("webhook_url", e.target.value)}
                    />
                    {(formData.webhook_url || "").trim() !== "" && (
                        <>
                            <div className="space-y-1">
                                <Label className="text-xs">{t("ruleDialog.dedupWindow")}</Label>
                                <Input
                                    type="number"
                                    min={0}
                                    placeholder="0"
                                    value={formData.webhook_deduplication ?? 0}
                                    onChange={(e) => updateField("webhook_deduplication", parseInt(e.target.value) || 0)}
                                />
                                <p className="text-[12px] text-muted-foreground">
                                    {t("ruleDialog.dedupHint")}
                                </p>
                            </div>
                            <div className="space-y-1">
                                <Label className="text-xs">{t("ruleDialog.headers")}</Label>
                                <AttributeInput
                                    attributes={formData.webhook_headers || {}}
                                    onChange={(next) => updateField("webhook_headers", next)}
                                    hint={t("ruleDialog.headersHint")}
                                    keyPlaceholder="Authorization"
                                    valuePlaceholder="Bearer …"
                                />
                            </div>
                        </>
                    )}
                </div>

                {/* ═══ Result ═══ */}
                {matcherCount > 0 && targetTag && (
                    <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3.5 py-3">
                        <p className="text-[11.5px] uppercase tracking-[0.12em] text-muted-foreground/70 mb-1.5">{t("ruleDialog.result")}</p>
                        <p className="text-[14px] leading-relaxed">
                            {describeRule(formData, targetKind, selectedBalancer)}
                        </p>
                        <Button
                            variant="outline"
                            size="sm"
                            className="h-7 text-xs mt-2"
                            onClick={() => setShowJson(v => !v)}
                        >
                            {showJson ? t("ruleDialog.hideJson") : t("ruleDialog.showJson")}
                        </Button>
                        {showJson && (
                            <pre dir="ltr" className="mt-2 text-[13px] font-mono text-muted-foreground bg-black/35 border border-white/[0.06] rounded-lg px-3 py-2.5 overflow-x-auto">
                                {buildXrayFragment(formData, targetKind)}
                            </pre>
                        )}
                    </div>
                )}
            </ResponsiveDialog>

            {/* Create a balancer without losing the rule being written. */}
            <BalancingRuleDialog
                open={balancerDialogOpen}
                onOpenChange={setBalancerDialogOpen}
                mode="create"
                rule={null}
                nodeId={nodeId}
                outbounds={outbounds}
                tunnels={tunnels}
                existingBalancers={balancingRules}
                compact
                onSaved={(tag) => {
                    setTargetKind("balancer")
                    setFormData(prev => ({ ...prev, outbound_tag: "", balancing_tag: tag }))
                    onBalancerCreated?.()
                }}
            />
        </>
    )
}

// ─── Presentation helpers ─────────────────────────────────

function SectionLabel({ children, right }: { children: React.ReactNode; right?: string }) {
    return (
        <div className="flex items-center gap-2 flex-1 min-w-0">
            <span className="text-[11.5px] uppercase tracking-[0.12em] text-muted-foreground/70 font-medium">{children}</span>
            {right && <span className="text-[12px] text-muted-foreground">{right}</span>}
            <span className="flex-1 h-px bg-white/[0.06]" />
        </div>
    )
}

function TargetCard({
    active,
    title,
    subtitle,
    onSelect,
    children,
}: {
    active: boolean
    title: string
    subtitle: string
    onSelect: () => void
    children: React.ReactNode
}) {
    return (
        <div
            onClick={onSelect}
            className={`rounded-xl border p-3.5 cursor-pointer transition-colors ${active ? "border-primary/45 bg-white/[0.05]" : "border-white/10 bg-white/[0.012] hover:bg-white/[0.03]"
                }`}
        >
            <div className="flex items-center gap-2">
                <span className={`w-3.5 h-3.5 rounded-full border shrink-0 ${active ? "border-primary bg-primary" : "border-white/25"}`} />
                <span className="text-[14px] font-semibold">{title}</span>
            </div>
            <p className="text-[12px] text-muted-foreground mt-0.5 mb-2.5 ms-[22px]">{subtitle}</p>
            {/* Controls stay live while the card is unselected: acting on one picks the
                card in the same click, instead of making the user select then act. */}
            <div className={`ms-[22px] ${active ? "" : "opacity-50"}`}>{children}</div>
        </div>
    )
}

function ConditionCard({
    spec,
    onRemove,
    children,
}: {
    spec: ConditionSpec
    onRemove: () => void
    children: React.ReactNode
}) {
    const { t } = useTranslation("routing")
    const label = conditionLabel(spec.key)
    return (
        <div className="rounded-xl border border-white/[0.06] bg-white/[0.014] px-3.5 py-3">
            <div className="flex items-center gap-2 mb-2.5">
                <span className="text-[13.5px] font-semibold">{label}</span>
                <Badge variant="outline" className="text-[11px] text-muted-foreground">{t(`ruleDialog.scope.${spec.scope}`)}</Badge>
                <button
                    type="button"
                    onClick={onRemove}
                    className="ms-auto p-1 -me-1 rounded text-muted-foreground hover:text-red-400 hover:bg-destructive/15"
                    aria-label={t("ruleDialog.removeCondition", { label })}
                >
                    <HiX className="w-3.5 h-3.5" />
                </button>
            </div>
            {children}
        </div>
    )
}

function ConditionMenu({ options, onPick }: { options: ConditionSpec[]; onPick: (key: ConditionKey) => void }) {
    const { t } = useTranslation("routing")
    if (options.length === 0) return null
    const destination = options.filter(o => o.scope === "destination")
    const source = options.filter(o => o.scope === "source")
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="success" size="sm" className="h-7 text-xs shrink-0">
                    <HiOutlinePlus className="w-3.5 h-3.5 me-1" />
                    {t("ruleDialog.addCondition")}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[300px]">
                {destination.length > 0 && (
                    <>
                        <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
                            {t("ruleDialog.menuDestination")}
                        </DropdownMenuLabel>
                        {destination.map(o => (
                            <DropdownMenuItem key={o.key} onSelect={() => onPick(o.key)}>
                                {conditionLabel(o.key)}
                                <span className="ms-auto text-[12px] text-muted-foreground">{conditionExample(o.key)}</span>
                            </DropdownMenuItem>
                        ))}
                    </>
                )}
                {destination.length > 0 && source.length > 0 && <DropdownMenuSeparator />}
                {source.length > 0 && (
                    <>
                        <DropdownMenuLabel className="text-[11px] uppercase tracking-wider text-muted-foreground">
                            {t("ruleDialog.menuSource")}
                        </DropdownMenuLabel>
                        {source.map(o => (
                            <DropdownMenuItem key={o.key} onSelect={() => onPick(o.key)}>
                                {conditionLabel(o.key)}
                                <span className="ms-auto text-[12px] text-muted-foreground">{conditionExample(o.key)}</span>
                            </DropdownMenuItem>
                        ))}
                    </>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

function AttributeInput({
    attributes,
    onChange,
    hint,
    keyPlaceholder,
    valuePlaceholder,
}: {
    attributes: Record<string, string>
    onChange: (next: Record<string, string>) => void
    hint?: string
    keyPlaceholder?: string
    valuePlaceholder?: string
}) {
    const { t } = useTranslation("routing")
    const [key, setKey] = useState("")
    const [val, setVal] = useState("")

    const add = () => {
        const k = key.trim()
        const v = val.trim()
        if (!k || !v) return
        onChange({ ...attributes, [k]: v })
        setKey("")
        setVal("")
    }

    return (
        <div className="space-y-2">
            <p className="text-[12px] text-muted-foreground">{hint ?? t("ruleDialog.attrHint")}</p>
            <div className="flex gap-2">
                <Input placeholder={keyPlaceholder ?? t("ruleDialog.attrKeyPlaceholder")} value={key} onChange={(e) => setKey(e.target.value)} className="flex-1" />
                <Input
                    placeholder={valuePlaceholder ?? t("ruleDialog.attrValuePlaceholder")}
                    value={val}
                    onChange={(e) => setVal(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add())}
                    className="flex-1"
                />
                <Button type="button" size="icon" variant="success" onClick={add}>
                    <HiOutlinePlus className="w-4 h-4" />
                </Button>
            </div>
            {Object.keys(attributes).length > 0 && (
                <div className="flex flex-wrap gap-1">
                    {Object.entries(attributes).map(([k, v]) => (
                        <Badge key={k} variant="secondary" className="gap-1">
                            <span className="text-xs opacity-60">{k}:</span>
                            {v}
                            <button
                                onClick={() => {
                                    const next = { ...attributes }
                                    delete next[k]
                                    onChange(next)
                                }}
                                className="ms-1 p-1 -me-1 rounded hover:bg-destructive/20 hover:text-red-500"
                            >
                                <HiX className="w-3 h-3" />
                            </button>
                        </Badge>
                    ))}
                </div>
            )}
        </div>
    )
}

/** Plain-English read-back of the rule — catches the mistake the form can't. */
function describeRule(
    data: Partial<RoutingRule>,
    targetKind: "outbound" | "balancer",
    balancer?: BalancingRule,
): string {
    const t = (key: string, opts?: Record<string, unknown>) => i18n.t(`routing:ruleDialog.describe.${key}`, opts ?? {}) as string
    const and = t("and")
    const from: string[] = []
    if (data.inbound_tags?.length) from.push(t("inbound", { list: data.inbound_tags.join(", ") }))
    if (data.source_ips?.length) from.push(t("sourceIp", { list: data.source_ips.join(", ") }))
    if (data.source_ports?.length) from.push(t("sourcePort", { list: data.source_ports.join(", ") }))
    if (data.user_emails?.length) from.push(t("user", { list: data.user_emails.join(", ") }))
    if (data.process_names?.length) from.push(t("process", { list: data.process_names.join(", ") }))

    const to: string[] = []
    if (data.domain_rules?.length) to.push(t("domainMatchers", { count: data.domain_rules.length }))
    if (data.geoip_rules?.length) to.push(t("ipMatchers", { count: data.geoip_rules.length }))
    if (data.port_rules?.length) to.push(t("port", { list: data.port_rules.join(", ") }))
    if (data.protocol_rules?.length) to.push(t("protocol", { list: data.protocol_rules.join(", ") }))
    if (data.attributes && Object.keys(data.attributes).length) to.push(t("headerMatchers", { count: Object.keys(data.attributes).length }))

    const parts: string[] = [t("traffic")]
    if (from.length) parts.push(t("from", { list: from.join(and) }))
    if (data.network_rules?.length) parts.push(t("over", { list: data.network_rules.join(", ") }))
    if (to.length) parts.push(t("goingTo", { list: to.join(and) }))
    if (!from.length && !to.length && !data.network_rules?.length) parts.push(t("anyKind"))

    let target: string
    if (targetKind === "balancer") {
        target = t("balancer", { tag: data.balancing_tag })
        if (balancer) {
            target += t("balancerDetail", {
                strategy: strategyName(balancer.strategy).toLowerCase(),
                count: balancer.outbound_selectors.length,
            })
            if (balancer.fallback_tag) target += t("fallingBack", { tag: balancer.fallback_tag })
        }
    } else {
        target = t("outbound", { tag: data.outbound_tag })
    }

    return t("sentence", { subject: parts.join(" "), target })
}

/** The xray routing-rule fragment this form produces — for operators who read config, not forms. */
function buildXrayFragment(data: Partial<RoutingRule>, targetKind: "outbound" | "balancer"): string {
    const { geoip, ipcidr } = splitGeoIPCIDR(data.geoip_rules || [])
    const fragment: Record<string, unknown> = { type: "field", ruleTag: data.rule_tag || "" }
    if (data.domain_rules?.length) {
        fragment.domain = data.domain_rules.map(d => (d.type === "plain" ? d.value : `${d.type === "regex" ? "regexp" : d.type}:${d.value}`))
    }
    const ip = [...geoip, ...ipcidr]
    if (ip.length) fragment.ip = ip
    if (data.port_rules?.length) fragment.port = data.port_rules.join(",")
    if (data.network_rules?.length) fragment.network = data.network_rules.join(",")
    if (data.protocol_rules?.length) fragment.protocol = data.protocol_rules
    if (data.attributes && Object.keys(data.attributes).length) fragment.attrs = data.attributes
    if (data.inbound_tags?.length) fragment.inboundTag = data.inbound_tags
    if (data.user_emails?.length) fragment.user = data.user_emails
    if (data.source_ips?.length) fragment.source = data.source_ips
    if (data.source_ports?.length) fragment.sourcePort = data.source_ports.join(",")
    if (data.process_names?.length) fragment.process = data.process_names
    if (data.local_ips?.length) fragment.localIP = data.local_ips
    if (data.local_ports?.length) fragment.localPort = data.local_ports.join(",")
    if (data.vless_routes?.length) fragment.vlessRoute = data.vless_routes.join(",")
    if (targetKind === "balancer") fragment.balancerTag = data.balancing_tag || ""
    else fragment.outboundTag = data.outbound_tag || ""
    if ((data.webhook_url || "").trim()) {
        const webhook: Record<string, unknown> = { url: data.webhook_url }
        if (data.webhook_deduplication) webhook.deduplication = data.webhook_deduplication
        if (data.webhook_headers && Object.keys(data.webhook_headers).length) {
            webhook.headers = data.webhook_headers
        }
        fragment.webhook = webhook
    }
    return JSON.stringify(fragment, null, 2)
}

// Helper Components
function DomainInput({ onAdd }: { onAdd: (type: DomainMatcher["type"], value: string) => void }) {
    const { t } = useTranslation("routing")
    const [type, setType] = useState<DomainMatcher["type"]>("domain")
    const [value, setValue] = useState("")
    const [bulkMode, setBulkMode] = useState(false)
    const [bulkText, setBulkText] = useState("")
    const [bulkType, setBulkType] = useState<DomainMatcher["type"]>("domain")

    const handleAdd = () => {
        if (value.trim()) {
            onAdd(type, value)
            setValue("")
        }
    }

    const handleBulkAdd = () => {
        const lines = bulkText.trim().split("\n").filter(Boolean)
        lines.forEach((line) => onAdd(bulkType, line.trim()))
        setBulkText("")
        setBulkMode(false)
    }

    if (bulkMode) {
        return (
            <div className="space-y-2">
                <div className="flex items-center justify-between">
                    <Select value={bulkType} onValueChange={(v) => setBulkType(v as DomainMatcher["type"])}>
                        <SelectTrigger className="w-[180px]">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {DOMAIN_TYPES.map((dt) => (
                                <SelectItem key={dt} value={dt}>
                                    {t(`ruleDialog.domainTypes.${dt}`)}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <Button variant="ghost" size="sm" onClick={() => setBulkMode(false)}>{t("ruleDialog.single")}</Button>
                </div>
                <Textarea
                    placeholder={t("ruleDialog.bulkPlaceholder")}
                    value={bulkText}
                    onChange={(e) => setBulkText(e.target.value)}
                    rows={4}
                    className="font-mono text-sm"
                />
                <Button size="sm" onClick={handleBulkAdd} disabled={!bulkText.trim()}>
                    {t("ruleDialog.addAll", { count: bulkText.trim().split("\n").filter(Boolean).length })}
                </Button>
            </div>
        )
    }

    return (
        <div className="flex flex-col md:flex-row gap-2 flex-1">
            <Select value={type} onValueChange={(v) => setType(v as DomainMatcher["type"])}>
                <SelectTrigger className="w-full md:w-[180px]">
                    <SelectValue />
                </SelectTrigger>
                <SelectContent>
                    {DOMAIN_TYPES.map((dt) => (
                        <SelectItem key={dt} value={dt}>
                            {t(`ruleDialog.domainTypes.${dt}`)}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            <div className="flex gap-2 flex-1">
                <Input
                    placeholder={t("ruleDialog.domainPlaceholder")}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), handleAdd())}
                    className="flex-1"
                />
                <Button type="button" size="icon" variant="success" onClick={handleAdd}>
                    <HiOutlinePlus className="w-4 h-4" />
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setBulkMode(true)}>{t("ruleDialog.bulk")}</Button>
            </div>
        </div>
    )
}
