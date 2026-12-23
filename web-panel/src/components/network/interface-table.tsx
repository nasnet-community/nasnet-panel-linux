import { useState } from "react"
import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import { isFarsi } from "@/i18n/format"
import { ChevronDown, Settings2, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { CopyableText } from "@/components/ui/copyable-text"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip"
import { PortName } from "@/components/network/port-name"
import { cn } from "@/lib/utils"
import { attachmentLabel, groupAddresses, linkLabel, linkTone } from "@/lib/network-labels"
import type {
    AssignRoleRequest,
    InterfaceRole,
    NetworkInterfaceView,
    UplinkSlot,
    UplinkView,
} from "@/lib/types/network"

/** Role + slot as one picker: stage 1 groups have one member each, so slots are
 *  what the operator actually thinks in. */
export interface RoleChoice {
    value: string
    label: string
    role: InterfaceRole
    slot: UplinkSlot
    /** Shown under the label, for roles whose name does not explain them. */
    note?: string
}

/** Label and note read the current language each time they are shown. */
function roleChoice(
    value: string,
    labelKey: string,
    role: InterfaceRole,
    slot: UplinkSlot,
    noteKey?: string,
): RoleChoice {
    return {
        value,
        role,
        slot,
        get label() {
            return i18n.t(`router:roles.${labelKey}`)
        },
        get note() {
            return noteKey ? i18n.t(`router:roles.${noteKey}`) : undefined
        },
    }
}

export const ROLE_CHOICES: RoleChoice[] = [
    roleChoice("unassigned", "unassigned", "unassigned", ""),
    roleChoice("wan:domestic", "domestic1", "wan", "domestic"),
    roleChoice("wan:domestic2", "domestic2", "wan", "domestic2", "backupDomesticNote"),
    roleChoice("wan:domestic3", "domestic3", "wan", "domestic3", "backupDomesticNote"),
    roleChoice("wan:domestic4", "domestic4", "wan", "domestic4", "backupDomesticNote"),
    roleChoice("wan:secondary", "secondary1", "wan", "secondary"),
    roleChoice("wan:secondary2", "secondary2", "wan", "secondary2"),
    roleChoice("wan:secondary3", "secondary3", "wan", "secondary3"),
    roleChoice("wan:secondary4", "secondary4", "wan", "secondary4"),
    roleChoice("lan", "lan", "lan", "", "lanNote"),
    roleChoice("lan_member", "lanMember", "lan_member", "", "lanMemberNote"),
    roleChoice("mgmt", "mgmt", "mgmt", ""),
]

function choiceValue(iface: NetworkInterfaceView): string {
    if (iface.role === "wan" && iface.slot) return `wan:${iface.slot}`
    return iface.role
}

/** One interface per slot. Showing who holds it beats a server-side reject. */
export function slotHolder(
    interfaces: NetworkInterfaceView[],
    slot: UplinkSlot,
    exceptKey: string,
): string | null {
    const held = interfaces.find((i) => i.role === "wan" && i.slot === slot && i.key !== exceptKey)
    return held ? held.label || held.if_name : null
}

/** The request a role pick turns into. Neither id is inferred server side:
 *  V8 wants the evictee named, V10 the bridge the member joins. */
export function buildAssignRequest(
    interfaces: NetworkInterfaceView[],
    iface: NetworkInterfaceView,
    choice: RoleChoice,
): AssignRoleRequest {
    const req: AssignRoleRequest = {
        interface_id: iface.id,
        role: choice.role,
        slot: choice.slot,
    }
    const holder = interfaces.find(
        (i) =>
            i.id !== iface.id &&
            i.role === choice.role &&
            (choice.slot === "" || i.slot === choice.slot),
    )
    if (holder) req.evict_id = holder.id
    if (choice.role === "lan_member") {
        const lan = interfaces.find((i) => i.role === "lan")
        if (lan) req.master_id = lan.id
    }
    return req
}

/** Everything about a port that changes how you'd assign it, in one place —
 *  these used to be scattered across two columns. */
export function caveats(iface: NetworkInterfaceView, all: NetworkInterfaceView[] = []): string[] {
    const out: string[] = []
    // One radio is a station or an access point, never both
    const sibling = iface.phy
        ? all.find((o) => o.phy === iface.phy && o.key !== iface.key && o.role !== "unassigned")
        : undefined
    if (sibling) {
        out.push(i18n.t("router:ports.caveat.sharesRadio", { phy: iface.phy, sibling: sibling.if_name }))
    }
    if (iface.key_kind !== "permaddr") {
        out.push(i18n.t("router:ports.caveat.noPermMac"))
    }
    if (iface.confidence > 0 && iface.confidence < 100) {
        out.push(i18n.t("router:ports.caveat.confidence", { pct: iface.confidence }))
    }
    if (iface.usb_speed_mbit === 480) {
        out.push(i18n.t("router:ports.caveat.usb2"))
    }
    return out
}

const DOT: Record<string, string> = {
    up: "bg-status-success",
    warn: "bg-status-warning",
    down: "bg-status-danger",
    absent: "bg-status-neutral",
}

/** Caveats inline made a three-note row three times taller than its neighbours,
 *  so they live behind one marker instead. */
function Caveats({ notes }: { notes: string[] }) {
    const { t } = useTranslation("router")
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className="text-status-warning hover:bg-status-warning/10 focus-visible:ring-ring -mx-1 flex items-center gap-1 rounded px-1 text-xs transition-colors focus-visible:ring-2 focus-visible:outline-none"
                >
                    <TriangleAlert className="h-3.5 w-3.5" />
                    {t("ports.caveats", { count: notes.length })}
                </button>
            </PopoverTrigger>
            <PopoverContent side={isFarsi() ? "left" : "right"} align="start" className="max-w-xs">
                <ul className="space-y-2 text-xs leading-relaxed">
                    {notes.map((n) => (
                        <li key={n} className="flex gap-2">
                            <span className="bg-status-warning mt-1.5 h-1 w-1 shrink-0 rounded-full" />
                            {n}
                        </li>
                    ))}
                </ul>
            </PopoverContent>
        </Popover>
    )
}

function Identity({ iface, all }: { iface: NetworkInterfaceView; all: NetworkInterfaceView[] }) {
    const { t } = useTranslation("router")
    const notes = caveats(iface, all)
    return (
        <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-sm font-medium">{iface.if_name}</span>
                {!iface.present && (
                    <Badge variant="warning" className="px-1.5 py-0 text-[11px]">
                        {t("ports.absent")}
                    </Badge>
                )}
                {notes.length > 0 && <Caveats notes={notes} />}
            </div>
            <PortName iface={iface} />
            {!iface.present && (
                <p className="text-text-tertiary text-xs">{t("ports.roleKept")}</p>
            )}
        </div>
    )
}

function Attachment({ iface }: { iface: NetworkInterfaceView }) {
    return (
        <div className="space-y-0.5">
            <Tooltip>
                <TooltipTrigger asChild>
                    <span className="text-text-secondary cursor-help text-sm">
                        {attachmentLabel(iface.source)}
                    </span>
                </TooltipTrigger>
                <TooltipContent side="top" className="font-mono text-xs">
                    {iface.source}
                </TooltipContent>
            </Tooltip>
            {iface.driver && (
                <p className="text-text-tertiary font-mono text-xs">{iface.driver}</p>
            )}
        </div>
    )
}

function Addresses({ iface }: { iface: NetworkInterfaceView }) {
    const { t } = useTranslation("router")
    const [open, setOpen] = useState(false)
    const { primary, extra } = groupAddresses(iface.addrs)

    if (!primary) {
        return <span className="text-text-tertiary text-xs">{t("health.noAddress")}</span>
    }

    return (
        <div className="space-y-1">
            <CopyableText text={primary} className="font-mono text-xs" />
            {open &&
                extra.map((a) => (
                    <CopyableText
                        key={a}
                        text={a}
                        className="text-text-tertiary font-mono text-xs"
                    />
                ))}
            {extra.length > 0 && (
                <button
                    type="button"
                    onClick={() => setOpen((v) => !v)}
                    aria-expanded={open}
                    className="text-text-tertiary hover:text-foreground focus-visible:ring-ring flex items-center gap-1 rounded text-[12px] transition-colors focus-visible:ring-2 focus-visible:outline-none"
                >
                    <ChevronDown
                        className={cn(
                            "h-3 w-3 transition-transform duration-150",
                            open && "rotate-180",
                        )}
                    />
                    {open ? t("ports.hide") : t("ports.more", { count: extra.length })}
                </button>
            )}
        </div>
    )
}

function LinkState({ iface, uplink }: { iface: NetworkInterfaceView; uplink?: UplinkView }) {
    const tone = linkTone(iface, uplink)
    return (
        <div className="space-y-0.5">
            <div className="flex items-center gap-2">
                <span
                    aria-hidden
                    className={cn("inline-block h-2 w-2 shrink-0 rounded-full", DOT[tone])}
                />
                <span className="text-sm">{linkLabel(iface, uplink)}</span>
            </div>
            {iface.speed_mbit > 0 && (
                <p className="text-text-tertiary font-mono text-xs">
                    {iface.speed_mbit} Mbit/s
                </p>
            )}
        </div>
    )
}

interface RoleSelectProps {
    iface: NetworkInterfaceView
    interfaces: NetworkInterfaceView[]
    onAssign: (iface: NetworkInterfaceView, choice: RoleChoice) => void
    disabled?: boolean
}

function RoleSelect({ iface, interfaces, onAssign, disabled }: RoleSelectProps) {
    const { t } = useTranslation("router")
    const assigned = iface.role !== "unassigned"
    const value = choiceValue(iface)
    const current = ROLE_CHOICES.find((c) => c.value === value)
    return (
        <Select
            value={value}
            disabled={disabled}
            onValueChange={(v) => {
                const choice = ROLE_CHOICES.find((c) => c.value === v)
                if (choice) onAssign(iface, choice)
            }}
        >
            <SelectTrigger
                aria-label={t("ports.roleFor", { name: iface.if_name })}
                className={cn(
                    "w-full sm:w-[230px]",
                    assigned ? "font-medium" : "text-text-tertiary",
                )}
            >
                {/* Label only: the item's note would land in the trigger and shove it off centre. */}
                <SelectValue>{current?.label}</SelectValue>
            </SelectTrigger>
            <SelectContent>
                {ROLE_CHOICES.map((c) => {
                    const holder = c.slot ? slotHolder(interfaces, c.slot, iface.key) : null
                    return (
                        <SelectItem key={c.value} value={c.value} disabled={!!holder}>
                            <span className="flex flex-col items-start">
                                <span>{holder ? t("ports.heldBy", { label: c.label, holder }) : c.label}</span>
                                {c.note && (
                                    <span className="text-text-tertiary text-xs">{c.note}</span>
                                )}
                            </span>
                        </SelectItem>
                    )
                })}
            </SelectContent>
        </Select>
    )
}

interface Props {
    onConfigure?: (iface: NetworkInterfaceView) => void
    interfaces: NetworkInterfaceView[]
    onAssign: (iface: NetworkInterfaceView, choice: RoleChoice) => void
    disabled?: boolean
    /** The probe verdicts; without them the dot falls back to carrier state. */
    uplinks?: UplinkView[]
}

export function InterfaceTable({ interfaces, onAssign, onConfigure, disabled, uplinks }: Props) {
    const { t } = useTranslation("router")
    const uplinkFor = (iface: NetworkInterfaceView) =>
        uplinks?.find((u) => u.if_name === iface.if_name)
    const canConfigure = (iface: NetworkInterfaceView) =>
        !!onConfigure && iface.role === "wan" && !iface.source.startsWith("wwan_") && iface.wan?.method !== "rawip"
    const configure = (iface: NetworkInterfaceView) => {
        if (!canConfigure(iface)) return null
        const label = t("ports.configureAria", { name: iface.label || iface.if_name })
        return (
            <Tooltip>
                <TooltipTrigger asChild>
                    {/* The span keeps the tooltip working while the button is disabled. */}
                    <span className="inline-flex shrink-0">
                        <Button
                            variant="outline"
                            size="icon"
                            className="h-9 w-9"
                            disabled={disabled || !iface.present}
                            aria-label={label}
                            onClick={() => onConfigure?.(iface)}
                        >
                            <Settings2 className="h-4 w-4" />
                        </Button>
                    </span>
                </TooltipTrigger>
                <TooltipContent side="top">{label}</TooltipContent>
            </Tooltip>
        )
    }
    const rows = interfaces.filter((i) => i.assignable)
    // Rows without the button keep its space, so the dropdowns stay in one column.
    const anyConfigure = rows.some(canConfigure)

    if (rows.length === 0) {
        return (
            <p className="text-text-secondary py-8 text-center text-sm">
                {t("ports.empty")}
            </p>
        )
    }

    return (
        <TooltipProvider delayDuration={200}>
            {/* Table below md becomes unreadable at five columns, so it stacks. */}
            <div className="hidden md:block">
                <Table>
                    <TableHeader>
                        <TableRow className="hover:bg-transparent">
                            <TableHead className="w-[26%]">{t("ports.colInterface")}</TableHead>
                            <TableHead className="w-[16%]">{t("ports.colAttachment")}</TableHead>
                            <TableHead className="w-[22%]">{t("ports.colAddresses")}</TableHead>
                            <TableHead className="w-[12%]">{t("ports.colLink")}</TableHead>
                            <TableHead className="text-end">{t("ports.colRole")}</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rows.map((iface) => (
                            <TableRow
                                key={iface.key}
                                className={cn("align-top", !iface.present && "opacity-60")}
                            >
                                <TableCell>
                                    <Identity iface={iface} all={interfaces} />
                                </TableCell>
                                <TableCell>
                                    <Attachment iface={iface} />
                                </TableCell>
                                <TableCell>
                                    <Addresses iface={iface} />
                                </TableCell>
                                <TableCell>
                                    <LinkState iface={iface} uplink={uplinkFor(iface)} />
                                </TableCell>
                                <TableCell className="text-end">
                                    <div className="flex items-center justify-end gap-2">
                                        <RoleSelect
                                            iface={iface}
                                            interfaces={interfaces}
                                            onAssign={onAssign}
                                            disabled={disabled}
                                        />
                                        {configure(iface) ?? (anyConfigure && <span aria-hidden className="w-9 shrink-0" />)}
                                    </div>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>

            <div className="space-y-3 md:hidden">
                {rows.map((iface) => (
                    <div
                        key={iface.key}
                        className={cn(
                            "border-border-subtle space-y-3 rounded-lg border p-3",
                            !iface.present && "opacity-60",
                        )}
                    >
                        <div className="flex items-start justify-between gap-3">
                            <Identity iface={iface} all={interfaces} />
                            <LinkState iface={iface} uplink={uplinkFor(iface)} />
                        </div>
                        <div className="flex items-start justify-between gap-3">
                            <Addresses iface={iface} />
                            <Attachment iface={iface} />
                        </div>
                        <div className="flex items-center gap-2 [&>*:first-child]:flex-1">
                            <RoleSelect
                                iface={iface}
                                interfaces={interfaces}
                                onAssign={onAssign}
                                disabled={disabled}
                            />
                            {configure(iface)}
                        </div>
                    </div>
                ))}
            </div>
        </TooltipProvider>
    )
}
