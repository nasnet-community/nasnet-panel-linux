import type { UseFormReturn } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { Server, ArrowRightLeft } from "lucide-react"
import { cn } from "@/lib/utils"
import { Input } from "@/components/ui/input"
import {
    FormField,
    FormItem,
    FormLabel,
    FormControl,
    FormMessage,
} from "@/components/ui/form"
import type { CoreFormData } from "@/lib/validations/core-schema"

export function GeneralTab({
    form,
    nodeName,
    builtIn,
}: {
    form: UseFormReturn<CoreFormData>
    nodeName: string
    /** the tunnel lives on the panel's built-in node */
    builtIn: boolean
}) {
    const { t } = useTranslation("cores")
    const egress = form.watch("egress_mode") ?? "direct"
    const egressError = form.formState.errors.egress_mode?.message

    return (
        <div className="space-y-4">
            {/* Node (read-only — set by the route) */}
            <div className="space-y-1.5">
                <span className="text-sm font-medium">{t("general.node")}</span>
                <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                    <Server className="size-4 text-muted-foreground" />
                    <span className="font-medium">{nodeName}</span>
                </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
                <FormField
                    control={form.control}
                    name="port"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t("general.port")}</FormLabel>
                            <FormControl>
                                <Input
                                    type="number"
                                    min={1}
                                    max={65535}
                                    // an emptied box is NaN, so it stays empty and the schema flags it
                                    value={Number.isFinite(field.value) ? field.value : ""}
                                    onChange={(e) => field.onChange(e.target.valueAsNumber)}
                                />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />
                <FormField
                    control={form.control}
                    name="listen"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t("general.listen")}</FormLabel>
                            <FormControl>
                                <Input
                                    value={field.value ?? ""}
                                    onChange={field.onChange}
                                    placeholder="0.0.0.0"
                                    className="font-mono"
                                />
                            </FormControl>
                            <FormMessage />
                        </FormItem>
                    )}
                />
            </div>

            <FormField
                control={form.control}
                name="remark"
                render={({ field }) => (
                    <FormItem>
                        <FormLabel>{t("general.remark")}</FormLabel>
                        <FormControl>
                            <Input
                                value={field.value ?? ""}
                                onChange={field.onChange}
                                placeholder={t("general.remarkPlaceholder")}
                            />
                        </FormControl>
                        <FormMessage />
                    </FormItem>
                )}
            />

            {/* Egress */}
            <div className="space-y-1.5">
                <span className="text-sm font-medium">{t("general.egress")}</span>
                <div className="grid grid-cols-2 gap-2">
                    <EgressOption
                        active={egress === "direct"}
                        onClick={() => form.setValue("egress_mode", "direct", { shouldDirty: true })}
                        title={t("general.direct")}
                        subtitle={builtIn ? t("general.directBuiltIn") : t("general.directNode")}
                    />
                    <EgressOption
                        active={egress === "xray"}
                        onClick={() => form.setValue("egress_mode", "xray", { shouldDirty: true })}
                        title={t("general.throughXray")}
                        subtitle={t("general.throughXraySubtitle")}
                    />
                </div>
                <div className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                    <ArrowRightLeft className="mt-0.5 size-4 shrink-0" />
                    <span>
                        {egress === "xray"
                            ? t("general.xrayNote")
                            : builtIn
                                ? t("general.builtInNote")
                                : t("general.directNote")}
                    </span>
                </div>
                {egressError && <p className="text-sm font-medium text-destructive">{egressError}</p>}
            </div>
        </div>
    )
}

function EgressOption({
    active,
    onClick,
    title,
    subtitle,
}: {
    active: boolean
    onClick: () => void
    title: string
    subtitle: string
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className={cn(
                "rounded-lg border p-3 text-start transition-colors",
                active
                    ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                    : "hover:border-foreground/20 hover:bg-accent",
            )}
        >
            <div className="text-sm font-medium">{title}</div>
            <div className="text-xs text-muted-foreground">{subtitle}</div>
        </button>
    )
}
