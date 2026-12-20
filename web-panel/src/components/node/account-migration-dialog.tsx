import { useMemo, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Monitor, Server, ArrowRight, AlertTriangle } from "lucide-react"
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
import { listNodes, listNodeInbounds } from "@/lib/api/nodes"
import { migrateAccount, Account } from "@/lib/api/accounts"
import { Trans, useTranslation } from "react-i18next"
import type { TFunction } from "i18next"

const makeSchema = (t: TFunction) => z.object({
    targetNodeId: z.string().min(1, t("migration.targetNodeRequired")),
    targetInboundId: z.string().min(1, t("migration.targetInboundRequired")),
})
type AccountMigrationValues = z.infer<ReturnType<typeof makeSchema>>

interface AccountMigrationDialogProps {
    account: Account | null
    sourceNodeId: number
    open: boolean
    onOpenChange: (open: boolean) => void
    onSuccess?: () => void
}

export function AccountMigrationDialog({
    account,
    sourceNodeId,
    open,
    onOpenChange,
    onSuccess
}: AccountMigrationDialogProps) {
    const { t } = useTranslation("node")
    const [isSubmitting, setIsSubmitting] = useState(false)
    const queryClient = useQueryClient()
    const schema = useMemo(() => makeSchema(t), [t])

    // Fetch potential target nodes
    const { data: nodes = [] } = useQuery({
        queryKey: ["nodes-migration", sourceNodeId],
        queryFn: async () => {
            const res = await listNodes()
            if (res.success && res.data) {
                // Same-node + different-inbound is a valid migration.
                return res.data
            }
            return []
        },
        enabled: open && !!account,
    })

    const form = useForm<AccountMigrationValues>({
        resolver: zodResolver(schema),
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

    const handleSubmit = async (values: AccountMigrationValues) => {
        if (!account) return

        setIsSubmitting(true)
        try {
            const res = await migrateAccount(
                account.id,
                parseInt(values.targetInboundId)
            )

            if (res.success) {
                toast.success(t("accountMigration.migrated"))
                onOpenChange(false)
                onSuccess?.()
                // Invalidate keys
                queryClient.invalidateQueries({ queryKey: ["accounts"] })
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

    if (!account) return null

    const sourceNodeName = nodes.find(n => n.id === sourceNodeId)?.name || t("accountMigration.currentNode")
    const targetNodeName = nodes.find(n => n.id.toString() === targetNodeId)?.name || t("migration.targetNode")

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[500px]">
                {/* ... Header ... */}
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Server className="w-5 h-5 text-blue-500" />
                        {t("accountMigration.title")}
                    </DialogTitle>
                    <DialogDescription>
                        <Trans t={t} i18nKey="accountMigration.description" values={{ email: account.email }} components={{ b: <strong dir="ltr" /> }} />
                    </DialogDescription>
                </DialogHeader>

                <Alert variant="default" className="bg-blue-500/10 text-blue-600 border-blue-500/20">
                    <Monitor className="h-4 w-4" />
                    <AlertTitle>{t("accountMigration.liveTransfer")}</AlertTitle>
                    <AlertDescription>
                        {t("accountMigration.liveTransferNote")}
                    </AlertDescription>
                </Alert>

                <div className="flex items-center justify-between p-4 bg-muted/50 rounded-lg border my-2">
                    <div className="flex flex-col items-center gap-1">
                        <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center border">
                            <Server className="w-5 h-5 text-muted-foreground" />
                        </div>
                        <span className="text-xs font-medium text-muted-foreground">{t("migration.source")}</span>
                        <span className="text-sm font-semibold truncate max-w-[100px]">{sourceNodeName}</span>
                    </div>

                    <div className="flex flex-col items-center justify-center px-4">
                        <ArrowRight className="w-5 h-5 text-muted-foreground/50 rtl:rotate-180" />
                    </div>

                    <div className="flex flex-col items-center gap-1">
                        <div className="w-10 h-10 rounded-full bg-blue-100 dark:bg-blue-900/30 flex items-center justify-center border border-blue-200 dark:border-blue-800">
                            <Monitor className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                        </div>
                        <span className="text-xs font-medium text-muted-foreground">{t("migration.target")}</span>
                        <span className="text-sm font-semibold truncate max-w-[100px]">{targetNodeName}</span>
                    </div>
                </div>

                <Form {...form}>
                    <form className="space-y-4">
                        <FormField
                            control={form.control}
                            name="targetNodeId"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t("accountMigration.destinationNode")}</FormLabel>
                                    <Select
                                        onValueChange={(val) => {
                                            field.onChange(val)
                                            form.setValue("targetInboundId", "")
                                        }}
                                        defaultValue={field.value}
                                    >
                                        <FormControl>
                                            <SelectTrigger>
                                                <SelectValue placeholder={t("accountMigration.selectNode")} />
                                            </SelectTrigger>
                                        </FormControl>
                                        <SelectContent>
                                            {nodes.map((node) => (
                                                <SelectItem key={node.id} value={node.id.toString()}>
                                                    {node.name} <span className="text-muted-foreground ms-1" dir="ltr">({node.ip})</span>
                                                </SelectItem>
                                            ))}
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
                                    <FormLabel>{t("createAccount.inbound")}</FormLabel>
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
                                                    {inbound.tag} <span className="text-muted-foreground text-xs ms-1">({inbound.protocol}:{inbound.port})</span>
                                                </SelectItem>
                                            ))}
                                            {targetInbounds.length === 0 && targetNodeId && !isLoadingInbounds && (
                                                <div className="p-2 text-sm text-center text-muted-foreground">
                                                    {t("accountMigration.noInbounds")}
                                                </div>
                                            )}
                                        </SelectContent>
                                    </Select>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />

                        <DialogFooter className="gap-2 sm:gap-0 mt-4">
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => onOpenChange(false)}
                            >
                                {t("dangerZone.cancel")}
                            </Button>
                            <Button
                                type="button"
                                onClick={form.handleSubmit(handleSubmit, (errors) => {
                                    toast.error(t("accountMigration.selectBoth"))
                                })}
                                disabled={isSubmitting}
                            >
                                {isSubmitting ? t("migration.migrating") : t("migration.start")}
                            </Button>
                        </DialogFooter>
                    </form>
                </Form>
            </DialogContent>
        </Dialog>
    )
}
