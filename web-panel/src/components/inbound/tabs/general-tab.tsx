import { type UseFormReturn } from "react-hook-form"
import { useTranslation } from "react-i18next"
import { type InboundFormData } from "@/lib/validations/inbound-schema"
import { INBOUND_PRESETS } from "@/lib/presets/inbound-presets"
import { INBOUND_PROTOCOLS } from "@/lib/types"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
    FormControl,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
    FormDescription,
} from "@/components/ui/form"
import { TemplatePicker, type TemplateItem } from "@/components/connection-dialog/template-picker"
import { Callout, FormSection } from "@/components/connection-dialog/section"

// Built when shown, so preset names follow the current language.
const templateItems = (): TemplateItem[] => INBOUND_PRESETS.map((p) => ({
    id: p.id,
    name: p.name,
    tokens: p.tokens,
    description: p.description,
}))

const Optional = () => {
    const { t } = useTranslation("nodeNet")
    return <span className="text-xs font-normal text-text-tertiary">{t("form.optional")}</span>
}

interface GeneralTabProps {
    form: UseFormReturn<InboundFormData>
    mode: "create" | "edit"
    appliedPresetId: string | null
    onApplyPreset: (presetId: string) => void
}

export function GeneralTab({ form, mode, appliedPresetId, onApplyPreset }: GeneralTabProps) {
    const { t } = useTranslation("nodeNet")
    const protocol = form.watch("protocol")

    return (
        <div className="space-y-6">
            {mode === "create" && (
                <TemplatePicker
                    items={templateItems()}
                    appliedId={appliedPresetId}
                    onApply={onApplyPreset}
                    visibleCount={8}
                    sourceHint={t("form.sourceHint")}
                />
            )}

            <FormSection title={t("form.identity")}>
                <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
                    <FormField
                        control={form.control}
                        name="tag"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("form.tag")} <span className="text-text-tertiary">*</span></FormLabel>
                                <FormControl>
                                    <Input dir="ltr" placeholder="vless-de-fra" {...field} />
                                </FormControl>
                                <FormMessage />
                                <FormDescription className="text-xs">
                                    {t("inboundGeneral.tagHint")}
                                </FormDescription>
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="remark"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("inboundPanel.remark")}</FormLabel>
                                <FormControl>
                                    <Input placeholder="Frankfurt · Hetzner" {...field} value={field.value || ""} />
                                </FormControl>
                                <FormDescription className="text-xs">
                                    {t("form.remarkHint")}
                                </FormDescription>
                            </FormItem>
                        )}
                    />
                </div>
            </FormSection>

            <FormSection title={t("form.tabs.protocol")}>
                <FormField
                    control={form.control}
                    name="protocol"
                    render={({ field }) => (
                        <FormItem>
                            <FormLabel>{t("form.tabs.protocol")}</FormLabel>
                            <Select value={field.value} onValueChange={field.onChange}>
                                <FormControl>
                                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                                </FormControl>
                                <SelectContent>
                                    {INBOUND_PROTOCOLS.map((p) => (
                                        <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <FormDescription className="text-xs">
                                {t("inboundGeneral.protocolHint")}
                            </FormDescription>
                        </FormItem>
                    )}
                />
            </FormSection>

            <FormSection title={t("inboundGeneral.listener")}>
                <div className="grid grid-cols-2 items-start gap-4 md:grid-cols-[minmax(0,1fr)_148px_minmax(0,1.4fr)]">
                    <FormField
                        control={form.control}
                        name="listen"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("inboundPanel.listen")}</FormLabel>
                                <FormControl>
                                    <Input dir="ltr" placeholder="0.0.0.0" {...field} value={field.value || ""} />
                                </FormControl>
                                <FormDescription className="text-xs">{t("inboundGeneral.listenHint")}</FormDescription>
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="port"
                        render={({ field }) => (
                            <FormItem>
                                <FormLabel>{t("form.port")} <span className="text-text-tertiary">*</span></FormLabel>
                                <FormControl>
                                    <Input
                                        dir="ltr"
                                        type="number"
                                        placeholder="443"
                                        {...field}
                                        value={field.value || ""}
                                        onChange={(e) => {
                                            // valueAsNumber is NaN for anything that isn't a clean
                                            // integer (e.g. "443abc"), letting zod flag it instead
                                            // of silently truncating.
                                            field.onChange(e.target.valueAsNumber)
                                        }}
                                    />
                                </FormControl>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                    <FormField
                        control={form.control}
                        name="port_range"
                        render={({ field }) => (
                            <FormItem className="col-span-2 md:col-span-1">
                                <FormLabel>{t("inboundPanel.portRange")} <Optional /></FormLabel>
                                <FormControl>
                                    <Input dir="ltr" placeholder={t("inboundGeneral.portRangePlaceholder")} {...field} value={field.value || ""} />
                                </FormControl>
                                <FormDescription className="text-xs">
                                    {t("inboundGeneral.portRangeHint")}
                                </FormDescription>
                                <FormMessage />
                            </FormItem>
                        )}
                    />
                </div>
            </FormSection>

            {["vless", "vmess", "trojan"].includes(protocol) && (
                <Callout>
                    {t("inboundGeneral.managedClients", { protocol: protocol.toUpperCase() })}
                </Callout>
            )}
        </div>
    )
}
