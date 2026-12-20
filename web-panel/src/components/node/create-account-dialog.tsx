import { useState, useEffect, useMemo } from "react"
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import * as z from "zod"
import { v4 as uuidv4 } from "uuid"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog"
import {
    Form,
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { HiOutlineRefresh } from "react-icons/hi"
import { useNodeInbounds } from "@/lib/queries/use-nodes"
import { useCreateAccount } from "@/lib/queries/use-accounts"
import { toast } from "@/lib/toast"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"

const makeSchema = (t: TFunction) => z.object({
    inbound_id: z.string().min(1, t("createAccount.selectInboundError")),
    email: z.string().email(t("createAccount.invalidEmail")),
    uuid: z.string().min(36, t("createAccount.uuidRequired")),
    flow: z.string().optional(),
})
type FormValues = z.infer<ReturnType<typeof makeSchema>>

interface CreateAccountDialogProps {
    nodeId: number
    open: boolean
    onOpenChange: (open: boolean) => void
    onSuccess?: () => void
    /** Preselects the inbound when opened from that inbound's client list. */
    defaultInboundId?: number
}

export function CreateAccountDialog({ nodeId, open, onOpenChange, onSuccess, defaultInboundId }: CreateAccountDialogProps) {
    const { t } = useTranslation("node")
    const { data: inbounds, isLoading: isLoadingInbounds } = useNodeInbounds(nodeId)
    const createMutation = useCreateAccount(nodeId)
    const formSchema = useMemo(() => makeSchema(t), [t])

    const form = useForm<FormValues>({
        resolver: zodResolver(formSchema),
        defaultValues: {
            inbound_id: defaultInboundId ? String(defaultInboundId) : "",
            email: "",
            uuid: "",
            flow: "",
        },
    })

    // Generate UUID on open if empty
    useEffect(() => {
        if (open && !form.getValues("uuid")) {
            form.setValue("uuid", uuidv4())
        }
    }, [open, form])

    // Reopening from an inbound's client list should land on that inbound.
    useEffect(() => {
        if (open && defaultInboundId) {
            form.setValue("inbound_id", String(defaultInboundId))
        }
    }, [open, defaultInboundId, form])

    function onSubmit(values: FormValues) {
        createMutation.mutate({
            inbound_id: parseInt(values.inbound_id),
            email: values.email,
            uuid: values.uuid,
            flow: values.flow,
        }, {
            onSuccess: () => {
                form.reset()
                form.setValue("uuid", uuidv4()) // Reset UUID for next time
                if (defaultInboundId) form.setValue("inbound_id", String(defaultInboundId))
                onOpenChange(false)
                onSuccess?.()
            }
        })
    }

    const generateUUID = (e: React.MouseEvent) => {
        e.preventDefault()
        form.setValue("uuid", uuidv4())
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[425px]">
                <DialogHeader>
                    <DialogTitle>{t("createAccount.title")}</DialogTitle>
                    <DialogDescription>
                        {t("createAccount.description")}
                    </DialogDescription>
                </DialogHeader>

                <Form {...form}>
                    <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
                        <FormField
                            control={form.control}
                            name="inbound_id"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t("createAccount.inbound")}</FormLabel>
                                    <FormControl>
                                        <select
                                            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                                            value={field.value}
                                            onChange={field.onChange}
                                            disabled={isLoadingInbounds}
                                        >
                                            <option value="" disabled>{t("createAccount.selectInbound")}</option>
                                            {inbounds?.map((inbound) => (
                                                <option key={inbound.id} value={inbound.id.toString()}>
                                                    {inbound.tag} ({inbound.protocol}:{inbound.port})
                                                </option>
                                            ))}
                                        </select>
                                    </FormControl>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />

                        <FormField
                            control={form.control}
                            name="email"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t("accessLogs.email")}</FormLabel>
                                    <FormControl>
                                        <Input placeholder="user@example.com" {...field} />
                                    </FormControl>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />

                        <FormField
                            control={form.control}
                            name="uuid"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>UUID</FormLabel>
                                    <div className="flex gap-2">
                                        <FormControl>
                                            <Input placeholder="UUID" {...field} />
                                        </FormControl>
                                        <Button
                                            variant="outline"
                                            size="icon"
                                            onClick={generateUUID}
                                            type="button"
                                            title={t("createAccount.generate")}
                                            aria-label={t("createAccount.generate")}
                                        >
                                            <HiOutlineRefresh className="h-4 w-4" />
                                        </Button>
                                    </div>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />

                        <FormField
                            control={form.control}
                            name="flow"
                            render={({ field }) => (
                                <FormItem>
                                    <FormLabel>{t("createAccount.flow")}</FormLabel>
                                    <FormControl>
                                        <Input placeholder="xtls-rprx-vision" {...field} />
                                    </FormControl>
                                    <FormDescription>
                                        {t("createAccount.flowHint")}
                                    </FormDescription>
                                    <FormMessage />
                                </FormItem>
                            )}
                        />

                        <DialogFooter>
                            <Button type="submit" disabled={createMutation.isPending}>
                                {createMutation.isPending ? t("createAccount.creating") : t("createAccount.title")}
                            </Button>
                        </DialogFooter>
                    </form>
                </Form>
            </DialogContent>
        </Dialog>
    )
}
