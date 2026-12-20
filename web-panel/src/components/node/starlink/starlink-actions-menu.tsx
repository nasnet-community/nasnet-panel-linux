import { useState } from "react"
import { useTranslation } from "react-i18next"
import { toast } from "@/lib/toast"
import {
    ArrowDownToLine, ArrowUpFromLine, ChevronDown, Eraser, LocateOff, Locate,
    RotateCcw, Stethoscope, TriangleAlert, CheckCircle2, XCircle,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
    DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { useStarlinkAction } from "@/lib/queries/use-starlink"
import type { StarlinkAction, StarlinkStatus } from "@/lib/types"
import { cn } from "@/lib/utils"
import { starlinkErrorMessage } from "./starlink-helpers"

interface StarlinkActionsMenuProps {
    nodeId: number
    nodeName: string
    status: StarlinkStatus
    /** When set the menu is disabled and this explains why. */
    disabledReason?: string
    onStarted?: (action: StarlinkAction) => void
    className?: string
}

interface ActionSpec {
    title: string
    description: string
    confirmLabel: string
    variant: "default" | "warning" | "destructive"
    typeToConfirm?: string
}

export function StarlinkActionsMenu({ nodeId, nodeName, status, disabledReason, onStarted, className }: StarlinkActionsMenuProps) {
    const { t } = useTranslation("starlink")
    const confirm = useConfirm()
    const mutation = useStarlinkAction(nodeId)
    const [selfTest, setSelfTest] = useState<{ passed: boolean; report: string } | null>(null)
    const noMotors = status.has_actuators !== "HAS_ACTUATORS_YES"

    const run = (action: StarlinkAction, spec: ActionSpec) =>
        confirm({
            ...spec,
            onConfirm: async () => {
                try {
                    const res = await mutation.mutateAsync({ action, confirm: spec.typeToConfirm })
                    toast.success(res.message)
                    if (res.self_test) setSelfTest(res.self_test)
                    onStarted?.(action)
                } catch (err) {
                    toast.error(starlinkErrorMessage(err))
                    throw err
                }
            },
        })

    const trigger = (
        <Button variant="outline" size="sm" disabled={!!disabledReason} className={cn("h-11 gap-1.5 sm:h-7", className)}>
            {t("actions.trigger")}
            <ChevronDown className="h-3.5 w-3.5 opacity-60" aria-hidden />
        </Button>
    )

    // No app-wide TooltipProvider exists; components wrap their own.
    if (disabledReason) {
        return (
            <TooltipProvider>
                <Tooltip>
                    <TooltipTrigger asChild><span tabIndex={0}>{trigger}</span></TooltipTrigger>
                    <TooltipContent>{disabledReason}</TooltipContent>
                </Tooltip>
            </TooltipProvider>
        )
    }

    return (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-72">
                    <Item icon={RotateCcw} label={t("actions.reboot.label")} hint={t("actions.reboot.hint")}
                        onSelect={() => run("reboot", {
                            title: t("actions.reboot.title"),
                            description: t("actions.reboot.description", { name: nodeName }),
                            confirmLabel: t("actions.reboot.confirm"), variant: "warning",
                        })} />
                    {status.stow_requested ? (
                        <Item icon={ArrowUpFromLine} label={t("actions.unstow.label")} hint={t("actions.unstow.hint")}
                            onSelect={() => run("unstow", {
                                title: t("actions.unstow.title"),
                                description: t("actions.unstow.description"),
                                confirmLabel: t("actions.unstow.confirm"), variant: "default",
                            })} />
                    ) : (
                        <Item icon={ArrowDownToLine} label={t("actions.stow.label")} hint={noMotors ? t("actions.stow.hintNoMotors") : t("actions.stow.hint")}
                            onSelect={() => run("stow", {
                                title: t("actions.stow.title"),
                                description: noMotors
                                    ? t("actions.stow.descriptionNoMotors")
                                    : t("actions.stow.description"),
                                confirmLabel: t("actions.stow.confirm"), variant: "warning",
                            })} />
                    )}
                    <Item icon={Eraser} label={t("actions.clearMap.label")} hint={t("actions.clearMap.hint")}
                        onSelect={() => run("clear-map", {
                            title: t("actions.clearMap.title"),
                            description: t("actions.clearMap.description"),
                            confirmLabel: t("actions.clearMap.confirm"), variant: "warning",
                        })} />
                    <Item icon={Stethoscope} label={t("actions.selfTest.label")} hint={t("actions.selfTest.hint")}
                        onSelect={() => run("self-test", {
                            title: t("actions.selfTest.title"),
                            description: t("actions.selfTest.description"),
                            confirmLabel: t("actions.selfTest.confirm"), variant: "default",
                        })} />

                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-[12px] font-medium uppercase tracking-[0.08em] text-red-400/80">{t("actions.dangerZone")}</DropdownMenuLabel>
                    {status.gps_inhibited ? (
                        <Item icon={Locate} label={t("actions.gpsRestore.label")} hint={t("actions.gpsRestore.hint")}
                            onSelect={() => run("gps-restore", {
                                title: t("actions.gpsRestore.title"),
                                description: t("actions.gpsRestore.description"),
                                confirmLabel: t("actions.gpsRestore.label"), variant: "default",
                            })} />
                    ) : (
                        <Item icon={LocateOff} label={t("actions.gpsInhibit.label")} hint={t("actions.gpsInhibit.hint")} danger
                            onSelect={() => run("gps-inhibit", {
                                title: t("actions.gpsInhibit.title"),
                                description: t("actions.gpsInhibit.description"),
                                confirmLabel: t("actions.gpsInhibit.label"), variant: "destructive",
                            })} />
                    )}
                    <Item icon={TriangleAlert} label={t("actions.factoryReset.label")} hint={t("actions.factoryReset.hint")} danger
                        onSelect={() => run("factory-reset", {
                            title: t("actions.factoryReset.title"),
                            description: t("actions.factoryReset.description"),
                            confirmLabel: t("actions.factoryReset.label"), variant: "destructive", typeToConfirm: nodeName,
                        })} />
                </DropdownMenuContent>
            </DropdownMenu>

            <Dialog open={!!selfTest} onOpenChange={(open) => !open && setSelfTest(null)}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            {selfTest?.passed
                                ? <CheckCircle2 className="h-5 w-5 text-emerald-400" aria-hidden />
                                : <XCircle className="h-5 w-5 text-red-400" aria-hidden />}
                            {selfTest?.passed ? t("actions.selfTest.passed") : t("actions.selfTest.failed")}
                        </DialogTitle>
                        <DialogDescription>{t("actions.selfTest.reportFrom")}</DialogDescription>
                    </DialogHeader>
                    <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-lg bg-muted/40 p-3 font-mono text-xs">
                        {selfTest?.report || t("actions.selfTest.noReport")}
                    </pre>
                </DialogContent>
            </Dialog>
        </>
    )
}

function Item({ icon: Icon, label, hint, danger, onSelect }: {
    icon: React.ComponentType<{ className?: string }>
    label: string
    hint: string
    danger?: boolean
    onSelect: () => void
}) {
    return (
        <DropdownMenuItem onSelect={onSelect} className="items-start gap-2.5 py-2">
            <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", danger ? "text-red-400" : "text-muted-foreground")} />
            <span className="flex flex-col">
                <span className={cn("text-sm font-medium", danger && "text-red-400")}>{label}</span>
                <span className="text-[12px] leading-4 text-muted-foreground">{hint}</span>
            </span>
        </DropdownMenuItem>
    )
}
