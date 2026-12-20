import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import {
    FormControl,
    FormDescription,
    FormField,
    FormItem,
    FormLabel,
    FormMessage,
} from "@/components/ui/form"
import { InfoPopover } from "@/components/ui/info-popover"
import type { NodeSettingsForm } from "@/hooks/use-node-settings-form"
import { useTranslation } from "react-i18next"

interface NodeSettingsBandwidthProps {
    settingsForm: NodeSettingsForm
    isStealth?: boolean
}

export function NodeSettingsBandwidth({ settingsForm, isStealth }: NodeSettingsBandwidthProps) {
    const { t } = useTranslation("node")
    const { form } = settingsForm
    const isEnabled = form.watch("bandwidth_enabled")

    return (
        <Card className="border-border/60 bg-card shadow-none">
            <CardHeader>
                <CardTitle className="text-base">{t("bandwidth.title")}</CardTitle>
                <CardDescription>
                    {t("bandwidth.description")}
                </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
                {isStealth ? (
                    <p className="text-sm text-muted-foreground">
                        {t("bandwidth.stealth")}
                    </p>
                ) : (
                    <>
                        <FormField
                            control={form.control}
                            name="bandwidth_enabled"
                            render={({ field }) => (
                                <FormItem className="flex items-center justify-between gap-4 rounded-lg border border-border/60 p-4">
                                    <div className="space-y-0.5">
                                        <FormLabel className="flex items-center gap-2">
                                            {t("bandwidth.enable")}
                                            <InfoPopover>
                                                {t("bandwidth.enableInfo")}
                                            </InfoPopover>
                                        </FormLabel>
                                        <FormDescription>
                                            {t("bandwidth.enableHint")}
                                        </FormDescription>
                                    </div>
                                    <FormControl>
                                        <Switch
                                            checked={field.value}
                                            onCheckedChange={field.onChange}
                                        />
                                    </FormControl>
                                </FormItem>
                            )}
                        />

                        {isEnabled && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 ms-2 ps-4 border-s-2 border-muted">
                                <FormField
                                    control={form.control}
                                    name="bandwidth_interface"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t("bandwidth.interface")}</FormLabel>
                                            <FormControl>
                                                <Input
                                                    placeholder="eth0" name={field.name} ref={field.ref} onBlur={field.onBlur}
                                                    value={field.value}
                                                    onChange={field.onChange}
                                                />
                                            </FormControl>
                                            <FormDescription>
                                                {t("bandwidth.interfaceHint")}
                                            </FormDescription>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                                <FormField
                                    control={form.control}
                                    name="bandwidth_total_bw"
                                    render={({ field }) => (
                                        <FormItem>
                                            <FormLabel>{t("bandwidth.total")}</FormLabel>
                                            <FormControl>
                                                <Input
                                                    type="number"
                                        name={field.name} ref={field.ref} onBlur={field.onBlur}
                                                    value={field.value}
                                                    onChange={(e) => field.onChange(Number(e.target.value))}
                                                />
                                            </FormControl>
                                            <FormDescription>
                                                {t("bandwidth.totalHint")}
                                            </FormDescription>
                                            <FormMessage />
                                        </FormItem>
                                    )}
                                />
                            </div>
                        )}
                    </>
                )}
            </CardContent>
        </Card>
    )
}
