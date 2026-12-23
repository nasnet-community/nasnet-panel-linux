import { useEffect, useState, type ReactNode } from "react"
import { Link, useNavigate } from "react-router"
import { Controller, type FieldPath } from "react-hook-form"
import { Activity, Cpu, FileText, IdCard, Plug, Power, RefreshCw, SatelliteDish, ScrollText, SlidersHorizontal, SquareTerminal, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Form } from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { toast } from "@/lib/toast"
import { deleteNode } from "@/lib/api/nodes"
import { useNodeSettingsForm } from "@/hooks/use-node-settings-form"
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes"
import type { NodeSettingsFormData } from "@/lib/validations/node-settings-schema"
import { DangerZone } from "@/components/node/danger-zone"
import { NodeSettingsBandwidth } from "./settings/node-settings-bandwidth"
import { AddressChange, AgentPortDialog, ConnectModeDialog } from "./settings/agent-moves"
import { SettingsPage, SettingsSection, type SettingsSectionMeta } from "@/components/settings-page/settings-page"
import { GroupFooter, OnOff, SettingRow, SettingsGroup, Value, type GroupFooterProps } from "@/components/settings-page/settings-group"
import { CountryLabel, CountryPicker } from "@/components/settings-page/country-picker"
import { isLocalNode } from "@/lib/node-kind"
import { cn } from "@/lib/utils"
import type { Node } from "@/lib/types"
import { Trans, useTranslation } from "react-i18next"
import { intlLocale } from "@/i18n/format"

type Field = FieldPath<NodeSettingsFormData>
type GroupId = "identity" | "availability" | "agent" | "ssh" | "logging" | "starlink" | "bandwidth"

const FIELDS: Record<GroupId, Field[]> = {
    identity: ["name", "country_code", "datacenter"],
    availability: ["is_active", "maintenance_mode", "maintenance_message"],
    agent: ["api_port"],
    ssh: ["ssh_enabled", "ssh_port"],
    logging: ["loglevel", "log_access", "log_error", "dnsLog", "enable_access_log"],
    starlink: ["starlink_enabled", "starlink_dish_address"],
    bandwidth: ["bandwidth_enabled", "bandwidth_interface", "bandwidth_total_bw"],
}
const LEVELS = ["debug", "info", "warning", "error", "none"] as const

interface NodeSettingsProps {
    node: Node
    onRefresh: () => void
    onDirtyChange?: (dirty: boolean) => void
}

/** A full node's settings: one page of groups, each edited and saved on its own. */
export function NodeSettings({ node, onRefresh, onDirtyChange }: NodeSettingsProps) {
    const { t } = useTranslation("node")
    const OFFLINE = t("charts.needsOnline")
    const navigate = useNavigate()
    const confirm = useConfirm()
    const settings = useNodeSettingsForm(node, { onRefresh })
    const { form, savedValues: saved, dirtyFields } = settings
    const unsaved = useUnsavedChanges(settings.isDirty)
    const [editing, setEditing] = useState<Partial<Record<GroupId, boolean>>>({})
    const [errors, setErrors] = useState<Partial<Record<GroupId, string>>>({})
    const [forceDelete, setForceDelete] = useState(false)
    const [modeOpen, setModeOpen] = useState(false)
    const [portOpen, setPortOpen] = useState(false)
    const [addrOpen, setAddrOpen] = useState(false)
    const local = isLocalNode(node)
    const online = node.is_online
    const stealth = !!node.is_stealth
    const direct = (node.connect_mode || "direct") === "direct"

    useEffect(() => { onDirtyChange?.(settings.isDirty) }, [settings.isDirty, onDirtyChange])
    useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

    const draft = form.watch()
    const fieldError = (f: Field) => form.formState.errors[f]?.message as string | undefined
    const dirtyIn = (g: GroupId) => FIELDS[g].filter(f => dirtyFields.includes(f))
    const dirtyCls = (f: Field) => dirtyFields.includes(f) && "border-amber-500/60"

    const startEdit = (g: GroupId) => { setEditing(e => ({ ...e, [g]: true })); setErrors(e => ({ ...e, [g]: undefined })) }
    const cancel = (g: GroupId) => {
        settings.discard(FIELDS[g])
        setEditing(e => ({ ...e, [g]: false }))
        setErrors(e => ({ ...e, [g]: undefined }))
    }
    const save = async (g: GroupId) => {
        setErrors(e => ({ ...e, [g]: undefined }))
        if (g === "availability" && saved.is_active && !draft.is_active && !await confirm({
            title: t("settings.outOfServiceTitle", { name: node.name }),
            description: t("settings.outOfServiceDescription"),
            confirmLabel: t("settings.outOfServiceConfirm"),
            variant: "destructive",
        })) return
        const res = await settings.save(FIELDS[g], t(`settings.groups.${g}`))
        if (res.invalid) requestAnimationFrame(() => form.setFocus(res.invalid!))
        else if (res.ok) setEditing(e => ({ ...e, [g]: false }))
        else setErrors(e => ({ ...e, [g]: res.error }))
    }
    const footer = (g: GroupId, effect?: GroupFooterProps["effect"]): GroupFooterProps | null => editing[g] ? {
        dirty: dirtyIn(g).length,
        effect,
        error: errors[g],
        invalid: FIELDS[g].some(f => !!form.formState.errors[f]),
        saving: settings.isSaving,
        onCancel: () => cancel(g),
        onSave: () => void save(g),
    } : null
    const edit = (g: GroupId, disabledReason?: string) => ({ editing: !!editing[g], onEdit: () => startEdit(g), disabledReason })

    const handleDelete = async () => {
        if (!await confirm({
            title: forceDelete ? t("settings.forceDeleteTitle") : t("settings.deleteTitle"),
            description: `${t("settings.deleteDescription", { name: node.name })}${forceDelete ? t("settings.deleteForceNote") : t("settings.deleteNeedsForce")}`,
            variant: "destructive", typeToConfirm: node.name, confirmLabel: forceDelete ? t("settings.forceDelete") : t("dangerZone.deleteNode"),
        })) return
        try {
            const res = await deleteNode(node.id, forceDelete)
            if (res.success) {
                toast.success(t("settings.deleted"))
                navigate("/nodes")
            } else if (res.error?.includes("has active")) {
                setForceDelete(true)
                toast.error(t("settings.hasActive"))
            } else {
                toast.error(res.error || t("settings.deleteFailed"))
            }
        } catch {
            toast.error(t("settings.deleteFailed"))
        }
    }

    // ---- what each group shows while reading and while editing ----
    const isEditing = (g: GroupId) => !!editing[g]
    const textInput = (f: Field, id: string, { className, ...props }: React.ComponentProps<"input"> = {}) => (
        <Input id={id} {...form.register(f)} aria-invalid={!!fieldError(f)} className={cn("h-9 max-w-[360px]", dirtyCls(f), className)} {...props} />
    )
    const numberInput = (f: Field, id: string, extra: { disabled?: boolean } = {}) => (
        <Controller control={form.control} name={f} render={({ field }) => (
            <Input
                id={id} type="number" inputMode="numeric" name={field.name} ref={field.ref} onBlur={field.onBlur}
                value={field.value as number} onChange={e => field.onChange(e.target.value === "" ? Number.NaN : Number(e.target.value))}
                aria-invalid={!!fieldError(f)} disabled={extra.disabled}
                className={cn("h-9 max-w-[160px] font-mono", dirtyCls(f))}
            />
        )} />
    )
    const switchInput = (f: Field, id: string, label: string) => (
        <Controller control={form.control} name={f} render={({ field }) => (
            <Switch id={id} ref={field.ref} checked={!!field.value} onCheckedChange={field.onChange} aria-label={label} />
        )} />
    )

    const sections: SettingsSectionMeta[] = [
        { id: "general", title: t("settings.sections.general"), icon: SlidersHorizontal, dirty: [...dirtyIn("identity"), ...dirtyIn("availability")].length > 0 },
        { id: "connection", title: t("settings.sections.connection"), icon: Plug, dirty: [...dirtyIn("agent"), ...dirtyIn("ssh")].length > 0 },
        { id: "logging", title: t("settings.sections.logging"), icon: ScrollText, dirty: dirtyIn("logging").length > 0 },
        { id: "monitoring", title: t("settings.sections.monitoring"), icon: Activity, dirty: [...dirtyIn("starlink"), ...dirtyIn("bandwidth")].length > 0 },
        // the router's Wipe and Nuke delete the panel too, so they live in the panel's Settings
        ...(local ? [] : [{ id: "danger", title: t("settings.sections.danger"), icon: TriangleAlert, danger: true }]),
    ]

    // ---- groups ----
    const identity = (
        <SettingsGroup
            id="identity" icon={IdCard} title={t("settings.groups.identity")} description={t("settings.identity.description")}
            edit={edit("identity")}
            footer={footer("identity", dirtyIn("identity").some(f => f === "name" || f === "country_code") ? { text: t("settings.identity.effect") } : null)}
        >
            <SettingRow label={t("settings.identity.name")} htmlFor={isEditing("identity") ? "node-name" : undefined} error={isEditing("identity") ? fieldError("name") : undefined}>
                {isEditing("identity") ? textInput("name", "node-name") : <Value>{saved.name}</Value>}
            </SettingRow>
            <SettingRow
                label={t("settings.identity.address")}
                hint={local ? t("settings.identity.addressLocal") : t("settings.identity.addressHint")}
                action={!local && (
                    <Button type="button" variant="outline" size="sm" className="h-8" disabled={isEditing("identity")} onClick={() => setAddrOpen(true)}>{t("settings.change")}</Button>
                )}
            >
                <Value mono>{node.ip}</Value>
            </SettingRow>
            <SettingRow label={t("settings.identity.country")} htmlFor={isEditing("identity") ? "node-country" : undefined} error={isEditing("identity") ? fieldError("country_code") : undefined}
                hint={isEditing("identity") ? t("settings.identity.countryHint") : undefined}>
                {isEditing("identity")
                    ? <Controller control={form.control} name="country_code" render={({ field }) => (
                        <CountryPicker id="node-country" value={field.value ?? ""} onChange={field.onChange} blank={t("settings.identity.detect")} noFlag dirty={dirtyFields.includes("country_code")} />
                    )} />
                    : <CountryLabel code={saved.country_code} blank={t("settings.notSet")} />}
            </SettingRow>
            <SettingRow label={t("settings.identity.datacenter")} htmlFor={isEditing("identity") ? "node-datacenter" : undefined} hint={isEditing("identity") ? t("settings.identity.datacenterHint") : undefined}>
                {isEditing("identity") ? textInput("datacenter", "node-datacenter", { placeholder: t("settings.identity.datacenterPlaceholder") }) : <Value>{saved.datacenter}</Value>}
            </SettingRow>
            <SettingRow label={t("settings.identity.node")}><Value mono>#{node.id}</Value></SettingRow>
        </SettingsGroup>
    )

    const maintOn = isEditing("availability") ? draft.maintenance_mode : saved.maintenance_mode
    const availability = (
        <SettingsGroup
            id="availability" icon={Power} title={t("settings.groups.availability")}
            description={local ? t("settings.availability.descriptionLocal") : t("settings.availability.description")}
            tone={!local && !saved.is_active ? "danger" : saved.maintenance_mode ? "warn" : "ok"}
            edit={edit("availability")}
            footer={footer("availability", dirtyIn("availability").includes("is_active")
                ? (draft.is_active ? { text: t("settings.availability.effectOn") } : { text: t("settings.availability.effectOff"), danger: true })
                : dirtyIn("availability").includes("maintenance_mode") ? { text: draft.maintenance_mode ? t("settings.availability.effectNoticeOn") : t("settings.availability.effectNoticeOff") } : null)}
        >
            {!local && (
                <SettingRow label={t("settings.availability.inService")} hint={isEditing("availability")
                    ? (draft.is_active ? t("settings.availability.inServiceOn") : t("settings.availability.inServiceOffEditing"))
                    : saved.is_active ? undefined : t("settings.availability.inServiceOff")}>
                    {isEditing("availability") ? switchInput("is_active", "node-active", t("settings.availability.inService")) : <OnOff on={saved.is_active} />}
                </SettingRow>
            )}
            <SettingRow
                label={t("settings.availability.maintenance")}
                hint={isEditing("availability")
                    ? t("settings.availability.maintenanceHint")
                    : saved.maintenance_mode && node.maintenance_since ? t("settings.availability.onSince", { date: new Date(node.maintenance_since).toLocaleString(intlLocale()) }) : undefined}
            >
                {isEditing("availability") ? switchInput("maintenance_mode", "node-maintenance", t("settings.availability.maintenance")) : <OnOff on={saved.maintenance_mode} />}
            </SettingRow>
            {maintOn && (
                <SettingRow label={t("settings.availability.notice")} htmlFor={isEditing("availability") ? "node-notice" : undefined}
                    error={isEditing("availability") ? fieldError("maintenance_message") : undefined}
                    hint={isEditing("availability") ? t("settings.availability.noticeHint") : undefined}>
                    {isEditing("availability")
                        ? <Textarea id="node-notice" dir="auto" rows={2} placeholder={t("settings.availability.noticePlaceholder")} {...form.register("maintenance_message")} className={cn("min-h-16", dirtyCls("maintenance_message"))} />
                        : <Value empty={t("settings.availability.defaultNotice")}>{saved.maintenance_message}</Value>}
                </SettingRow>
            )}
        </SettingsGroup>
    )

    const agent = !local && (
        <SettingsGroup
            id="agent" icon={Cpu} title={t("settings.groups.agent")} description={t("settings.agent.description")}
            edit={edit("agent", online ? undefined : OFFLINE)}
            advanced={{
                count: 1,
                held: dirtyIn("agent").includes("api_port") || !!fieldError("api_port"),
                openWhenEditing: true,
                children: (
                    <SettingRow label={t("settings.agent.apiPort")} htmlFor={isEditing("agent") ? "node-api-port" : undefined}
                        error={isEditing("agent") ? fieldError("api_port") : undefined} hint={t("settings.agent.apiPortHint")}>
                        {isEditing("agent") ? numberInput("api_port", "node-api-port") : <Value mono>{saved.api_port}</Value>}
                    </SettingRow>
                ),
            }}
            footer={footer("agent", dirtyIn("agent").includes("api_port") ? { text: t("settings.restartsXray") } : null)}
        >
            <SettingRow
                label={t("settings.agent.mode")}
                hint={direct ? t("settings.agent.modeDirect") : t("settings.agent.modeReverse")}
                action={
                    <span title={!online ? OFFLINE : isEditing("agent") ? t("settings.saveOrCancelFirst") : undefined}>
                        <Button type="button" variant="outline" size="sm" className="h-8" disabled={!online || isEditing("agent")} onClick={() => setModeOpen(true)}>
                            {direct ? t("settings.agent.switchToReverse") : t("settings.agent.switchToDirect")}
                        </Button>
                    </span>
                }
            >
                <Value>{direct ? t("settings.agent.direct") : t("settings.agent.reverse")}</Value>
            </SettingRow>
            {direct && (
                <SettingRow
                    label={t("settings.agent.agentPort")}
                    hint={online ? undefined : OFFLINE}
                    action={
                        <span title={!online ? OFFLINE : isEditing("agent") ? t("settings.saveOrCancelFirst") : undefined}>
                            <Button type="button" variant="outline" size="sm" className="h-8" disabled={!online || isEditing("agent")} onClick={() => setPortOpen(true)}>{t("settings.change")}</Button>
                        </span>
                    }
                >
                    <Value mono>{node.agent_port}</Value>
                </SettingRow>
            )}
        </SettingsGroup>
    )

    let sshUnavailable: ReactNode = null
    if (!local && !online) sshUnavailable = t("settings.ssh.offline")
    else if (stealth) sshUnavailable = t("settings.ssh.stealth")
    else if (settings.sshError || (!settings.sshStatus && !settings.sshLoading)) sshUnavailable = (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {settings.sshError || t("settings.ssh.readFailed")}
            <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => void settings.fetchSSHStatus()}>{t("settings.ssh.retry")}</Button>
        </span>
    )
    else if (!settings.sshStatus) sshUnavailable = t("settings.ssh.reading")
    const ssh = (
        <SettingsGroup
            id="ssh" icon={SquareTerminal} title={local ? t("settings.ssh.titleLocal") : t("settings.groups.ssh")}
            description={local ? t("settings.ssh.descriptionLocal") : t("settings.ssh.description")}
            tone={!sshUnavailable && saved.ssh_enabled ? "ok" : undefined}
            unavailable={sshUnavailable}
            action={!sshUnavailable && !isEditing("ssh") && (
                <Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground" onClick={() => void settings.fetchSSHStatus()} disabled={settings.sshLoading} aria-label={t("settings.ssh.refresh")}>
                    <RefreshCw className={cn("size-3.5", settings.sshLoading && "animate-spin")} />
                </Button>
            )}
            edit={edit("ssh", sshUnavailable ? (online ? t("settings.ssh.unavailableNow") : OFFLINE) : undefined)}
            footer={footer("ssh", dirtyIn("ssh").includes("ssh_enabled") && !draft.ssh_enabled
                ? { text: t("settings.ssh.effectStops") }
                : dirtyIn("ssh").length ? { text: t("settings.ssh.effectRestarts") } : null)}
        >
            <SettingRow label={t("settings.ssh.server")} hint={isEditing("ssh") ? (draft.ssh_enabled ? t("settings.ssh.serverOnHint") : t("settings.ssh.serverOffHint")) : undefined}>
                {isEditing("ssh") ? switchInput("ssh_enabled", "node-ssh", t("settings.ssh.server")) : <OnOff on={saved.ssh_enabled} onText={t("settings.ssh.running")} offText={t("settings.ssh.stopped")} />}
            </SettingRow>
            <SettingRow label={t("settings.ssh.port")} htmlFor={isEditing("ssh") ? "node-ssh-port" : undefined}
                error={isEditing("ssh") ? fieldError("ssh_port") : undefined}
                hint={isEditing("ssh") ? t("settings.ssh.portHint") : undefined}>
                {isEditing("ssh") ? numberInput("ssh_port", "node-ssh-port", { disabled: !draft.ssh_enabled }) : <Value mono>{saved.ssh_port}</Value>}
            </SettingRow>
        </SettingsGroup>
    )

    let logUnavailable: ReactNode = null
    if (!online) logUnavailable = t("settings.logging.offline")
    else if (settings.xrayError || (!settings.fullXrayConfig && !settings.xrayLoading)) logUnavailable = (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {settings.xrayError || t("settings.logging.readFailed")}
            <Button type="button" variant="outline" size="sm" className="h-7" onClick={() => void settings.fetchXrayConfig()}>{t("settings.logging.retry")}</Button>
        </span>
    )
    else if (!settings.fullXrayConfig) logUnavailable = t("settings.logging.reading")
    const levelLabel = (v: string) => (LEVELS as readonly string[]).includes(v) ? t(`settings.levels.${v}`) : v
    const logging = (
        <SettingsGroup
            id="logging" icon={FileText} title={t("settings.groups.logging")} description={t("settings.logging.description")}
            unavailable={logUnavailable}
            edit={edit("logging", logUnavailable ? (online ? t("settings.logging.notLoaded") : OFFLINE) : undefined)}
            advanced={{
                count: 2,
                held: ["log_access", "log_error"].some(f => dirtyIn("logging").includes(f as Field)),
                children: (<>
                    <SettingRow label={t("settings.logging.accessFile")} htmlFor={isEditing("logging") ? "node-log-access" : undefined} hint={isEditing("logging") ? t("settings.logging.emptyStops") : undefined}>
                        {isEditing("logging") ? textInput("log_access", "node-log-access", { className: "font-mono", placeholder: "/var/log/xray/access.log" }) : <Value mono empty={t("settings.logging.notWritten")}>{saved.log_access}</Value>}
                    </SettingRow>
                    <SettingRow label={t("settings.logging.errorFile")} htmlFor={isEditing("logging") ? "node-log-error" : undefined} hint={isEditing("logging") ? t("settings.logging.emptyStops") : undefined}>
                        {isEditing("logging") ? textInput("log_error", "node-log-error", { className: "font-mono", placeholder: "/var/log/xray/error.log" }) : <Value mono empty={t("settings.logging.notWritten")}>{saved.log_error}</Value>}
                    </SettingRow>
                </>),
            }}
            footer={footer("logging", dirtyIn("logging").some(f => f !== "enable_access_log") ? { text: t("settings.restartsXray") } : null)}
        >
            <SettingRow label={t("settings.logging.level")} htmlFor={isEditing("logging") ? "node-log-level" : undefined} hint={isEditing("logging") ? t("settings.logging.levelHint") : undefined}>
                {isEditing("logging")
                    ? <Controller control={form.control} name="loglevel" render={({ field }) => (
                        <Select value={field.value} onValueChange={field.onChange}>
                            <SelectTrigger id="node-log-level" aria-label={t("settings.logging.level")} className={cn("h-9 w-44", dirtyCls("loglevel"))}><SelectValue /></SelectTrigger>
                            <SelectContent>{LEVELS.map(v => <SelectItem key={v} value={v}>{t(`settings.levels.${v}`)}</SelectItem>)}</SelectContent>
                        </Select>
                    )} />
                    : <Value>{levelLabel(saved.loglevel)}</Value>}
            </SettingRow>
            <SettingRow label={t("settings.logging.dns")} hint={isEditing("logging") ? t("settings.logging.dnsHint") : undefined}>
                {isEditing("logging") ? switchInput("dnsLog", "node-dns-log", t("settings.logging.dns")) : <OnOff on={saved.dnsLog} />}
            </SettingRow>
            <SettingRow label={t("settings.logging.capture")} hint={isEditing("logging") ? t("settings.logging.captureHint") : undefined}>
                {isEditing("logging") ? switchInput("enable_access_log", "node-capture", t("settings.logging.capture")) : <OnOff on={saved.enable_access_log} />}
            </SettingRow>
        </SettingsGroup>
    )

    const starlinkOn = isEditing("starlink") ? draft.starlink_enabled : saved.starlink_enabled
    const starlink = (
        <SettingsGroup
            id="starlink" icon={SatelliteDish} title={t("settings.groups.starlink")} description={t("settings.starlink.description")}
            tone={saved.starlink_enabled && !stealth ? "ok" : undefined}
            unavailable={stealth ? t("settings.starlink.stealth") : undefined}
            edit={edit("starlink", stealth ? t("settings.starlink.notAvailable") : undefined)}
            footer={footer("starlink")}
        >
            <SettingRow label={t("settings.starlink.monitoring")} hint={isEditing("starlink") ? t("settings.starlink.monitoringHint") : undefined}>
                {isEditing("starlink") ? switchInput("starlink_enabled", "node-starlink", t("settings.starlink.monitoring")) : <OnOff on={saved.starlink_enabled} />}
            </SettingRow>
            {starlinkOn && (
                <SettingRow label={t("settings.starlink.dishAddress")} htmlFor={isEditing("starlink") ? "node-dish" : undefined} error={isEditing("starlink") ? fieldError("starlink_dish_address") : undefined}>
                    {isEditing("starlink") ? textInput("starlink_dish_address", "node-dish", { className: "font-mono", placeholder: "192.168.100.1:9200" }) : <Value mono>{saved.starlink_dish_address}</Value>}
                </SettingRow>
            )}
        </SettingsGroup>
    )

    const bandwidthDirty = dirtyIn("bandwidth").length
    const bandwidth = !local && (
        <div className="space-y-0">
            <Form {...form}><NodeSettingsBandwidth settingsForm={settings} isStealth={stealth} /></Form>
            {bandwidthDirty > 0 && (
                <div className="-mt-px overflow-hidden rounded-b-xl border border-border/60">
                    <GroupFooter dirty={bandwidthDirty} error={errors.bandwidth} saving={settings.isSaving}
                        onCancel={() => cancel("bandwidth")} onSave={() => void save("bandwidth")} />
                </div>
            )}
        </div>
    )

    return (
        <>
            <SettingsPage sections={sections}>
                <SettingsSection id="general" title={t("settings.sections.general")} icon={SlidersHorizontal}>{identity}{availability}</SettingsSection>
                <SettingsSection id="connection" title={t("settings.sections.connection")} icon={Plug}>{agent}{ssh}</SettingsSection>
                <SettingsSection id="logging" title={t("settings.sections.logging")} icon={ScrollText}>{logging}</SettingsSection>
                <SettingsSection id="monitoring" title={t("settings.sections.monitoring")} icon={Activity}>{starlink}{bandwidth}</SettingsSection>
                {local ? (
                    <p className="text-xs text-muted-foreground">
                        <Trans t={t} i18nKey="settings.localDanger" components={{ settingsLink: <Link to="/settings/danger" className="font-medium text-foreground underline underline-offset-2" /> }} />
                    </p>
                ) : (
                    <SettingsSection id="danger" title={t("settings.sections.danger")} icon={TriangleAlert} hideTitle>
                        <DangerZone nodeId={node.id} nodeName={node.name} onDelete={handleDelete}
                            deleteLabel={forceDelete ? t("settings.forceDeleteNode") : t("dangerZone.deleteNode")} forceDelete={forceDelete} online={online} />
                    </SettingsSection>
                )}
            </SettingsPage>

            <ConnectModeDialog node={node} open={modeOpen} onOpenChange={setModeOpen} onSwitched={onRefresh} />
            <AgentPortDialog node={node} open={portOpen} onOpenChange={setPortOpen} onMoved={onRefresh} />
            {!local && <AddressChange node={node} open={addrOpen} onOpenChange={setAddrOpen} onMoved={onRefresh} />}

            <Dialog open={unsaved.showDialog} onOpenChange={o => { if (!o) unsaved.cancelNavigation() }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("settings.unsavedTitle")}</DialogTitle>
                        <DialogDescription>{t("settings.unsavedDescription")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={unsaved.cancelNavigation}>{t("page.unsaved.keep")}</Button>
                        <Button variant="destructive" onClick={unsaved.confirmNavigation}>{t("page.unsaved.discard")}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    )
}
