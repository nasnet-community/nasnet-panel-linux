import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Monitor, Server, ArrowRight, AlertTriangle, AlertCircle } from "lucide-react"
import { toast } from "@/lib/toast"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import * as z from "zod"

import { Button } from "@/components/ui/button"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import {
    Form,
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { listNodes, listNodeInbounds, migrateNode } from "@/lib/api/nodes"
import { Node } from "@/lib/types"
import { Trans, useTranslation } from "react-i18next"
import type { TFunction } from "i18next"

const makeSchema = (t: TFunction) => z.object({
    targetNodeId: z.string().min(1, t("migration.targetNodeRequired")),
    targetInboundId: z.string().min(1, t("migration.targetInboundRequired")),
})
type MigrationValues = z.infer<ReturnType<typeof makeSchema>>

interface MigrationDialogProps {
    sourceNode: Node | null
    open: boolean
    onOpenChange: (open: boolean) => void
    onSuccess?: () => void
}

export function MigrationDialog({
    sourceNode,
    open,
    onOpenChange,
    onSuccess
}: MigrationDialogProps) {
    const { t } = useTranslation("node")
    const [isSubmitting, setIsSubmitting] = useState(false)
    const transformSchema = useMemo(() => makeSchema(t), [t])

    // Fetch potential target nodes (exclude source node)
    const { data: nodes = [] } = useQuery({
        queryKey: ["nodes-migration", sourceNode?.id],
        queryFn: async () => {
            const res = await listNodes()
            if (res.success && res.data) {
                // Filter out the source node
                return res.data.filter(n => n.id !== sourceNode?.id)
            }
            return []
        },
        enabled: open && !!sourceNode,
    })

    const form = useForm<MigrationValues>({
        resolver: zodResolver(transformSchema),
    })

    const targetNodeId = form.watch("targetNodeId")

    // Fetch inbounds for the selected target node
    const { data: targetInbounds = [], isLoading: isLoadingInbounds } = useQuery({
        queryKey: ["node-inbounds", targetNodeId],
        queryFn: async () => {
            if (!targetNodeId) return []
            const res = await listNodeInbounds(parseInt(targetNodeId))
            if (res.success && res.data) {
                return res.data
            }
            return []
        },
        enabled: !!targetNodeId,
    })

    const handleSubmit = async (values: MigrationValues) => {
        if (!sourceNode) return

        setIsSubmitting(true)
        try {
            const res = await migrateNode(
                sourceNode.id,
                parseInt(values.targetNodeId),
                parseInt(values.targetInboundId)
            )

            if (res.success) {
                toast.success(t("migration.queued"))
                onOpenChange(false)
                onSuccess?.()
            } else {
                toast.error(res.error || t("migration.failed"))
            }
        } catch (error) {
            toast.error(t("geofiles.unexpected"))
            console.error(error)
        } finally {
            setIsSubmitting(false)
        }
    }

    if (!sourceNode) return null

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[500px]">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Server className="w-5 h-5 text-blue-500" />
                        {t("migration.title")}
                    </DialogTitle>
                    <DialogDescription>
                        <Trans t={t} i18nKey="migration.description" values={{ name: sourceNode.name }} components={{ b: <strong /> }} />
                    </DialogDescription>
                </DialogHeader>

                <Alert variant="default" className="bg-amber-500/10 text-amber-600 border-amber-500/20">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>{t("migration.important")}</AlertTitle>
                    <AlertDescription>
                        {t("migration.warning")}
                    </AlertDescription>
                </Alert>

                <div className="flex items-center justify-between p-4 bg-muted/50 rounded-lg border">
                    <div className="flex flex-col items-center gap-1">
                        <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center text-red-600 border border-red-200">
                            <Server className="w-5 h-5" />
                        </div>
                        <span className="text-xs font-medium text-muted-foreground">{t("migration.source")}</span>
                        <span className="text-sm font-semibold">{sourceNode.name}</span>
                    </div>

                    <ArrowRight className="w-5 h-5 text-muted-foreground/50 rtl:rotate-180" />

                    <div className="flex flex-col items-center gap-1">
                        <div className="w-10 h-10 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 border border-emerald-200">
                            <Monitor className="w-5 h-5" />
                        </div>
                        <span className="text-xs font-medium text-muted-foreground">{t("migration.target")}</span>
                        <span className="text-sm font-semibold">
                            {nodes.find(n => n.id.toString() === targetNodeId)?.name || t("migration.selectNode")}
                        </span>
                    </div>
                </div>

                <Form {...form}>
                    <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-4">
                        <FormField
                            control={form.control}
                            name="targetNodeId"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t("migration.targetNode")}</FormLabel>
                                    <Select
                                        onValueChange={(val) => {
                                            field.onChange(val)
                                            form.setValue("targetInboundId", "") // Reset inbound when node changes
                                        }}
                                        defaultValue={field.value}
                                    >
                                        <FormControl>
                                            <SelectTrigger>
                                                <SelectValue placeholder={t("migration.selectDestination")} />
                                            </SelectTrigger>
                                        </FormControl>
                                        <SelectContent>
                                            {nodes.map((node) => (
                                                <SelectItem key={node.id} value={node.id.toString()}>
                                                    {node.name} ({node.ip})
                                                </SelectItem>
                                            ))}
                                            {nodes.length === 0 && (
                                                <div className="p-2 text-sm text-center text-muted-foreground">
                                                    {t("migration.noOtherNodes")}
                                                </div>
                                            )}
                                        </SelectContent>
                                    </Select>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />

                        <FormField
                            control={form.control}
                            name="targetInboundId"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t("migration.targetInbound")}</FormLabel>
                                    <Select
                                        onValueChange={field.onChange}
                                        defaultValue={field.value}
                                        disabled={!targetNodeId || isLoadingInbounds}
                                    >
                                        <FormControl>
                                            <SelectTrigger>
                                                <SelectValue placeholder={isLoadingInbounds ? t("migration.loadingInbounds") : t("migration.selectInbound")} />
                                            </SelectTrigger>
                                        </FormControl>
                                        <SelectContent>
                                            {targetInbounds.map((inbound) => (
                                                <SelectItem key={inbound.id} value={inbound.id.toString()}>
                                                    {inbound.remark} ({inbound.protocol} - {inbound.port})
                                                </SelectItem>
                                            ))}
                                            {targetInbounds.length === 0 && targetNodeId && !isLoadingInbounds && (
                                                <div className="p-2 text-sm text-center text-muted-foreground">
                                                    {t("migration.noInbounds")}
                                                </div>
                                            )}
                                        </SelectContent>
                                    </Select>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />

                        <DialogFooter className="gap-2 sm:gap-0">
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => onOpenChange(false)}
                            >
                                {t("dangerZone.cancel")}
                            </Button>
                            <Button type="submit" disabled={isSubmitting}>
                                {isSubmitting ? t("migration.migrating") : t("migration.start")}
                            </Button>
                        </DialogFooter>
                    </form>
                </Form>
            </DialogContent>
        </Dialog>
    )
}
