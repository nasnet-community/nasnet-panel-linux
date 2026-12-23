import { useTranslation } from "react-i18next"
import { Reveal, Swap } from "@/components/motion"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, Segment } from "@/components/router/parts"
import type { WANConfig } from "@/lib/types/network"

interface Props {
    config: WANConfig
    onChange: (patch: Partial<WANConfig>) => void
    errors: Record<string, string>
    /** What the line does by itself, under "Automatic". */
    hint: string
    /** The provider's own router sits outside the address range. Few lines need it. */
    withOutside?: boolean
}

const FIELD = "h-11 font-mono"

/** Where a line gets its address from, and the numbers when that is a person. */
export function AddressFields({ config, onChange, errors, hint, withOutside }: Props) {
    const { t } = useTranslation("router")
    const [address = "", prefix = ""] = config.static_address.split("/")
    const byHand = config.method === "static"
    const set = (a: string, p: string) => onChange({ static_address: a || p ? `${a}/${p}` : "" })
    return (
        <div className="grid grid-cols-1 gap-4">
            <div className="space-y-1.5">
                <p className="text-sm font-semibold">{t("line.address")}</p>
                <Segment
                    size="lg"
                    label={t("line.address")}
                    value={byHand ? "static" : "dhcp4"}
                    options={[{ value: "dhcp4", label: t("line.automatic") }, { value: "static", label: t("line.byHand") }]}
                    onChange={(method) => onChange({ method })}
                />
                <Swap as="div" fit on={byHand}><p className="text-sm text-text-secondary">{byHand ? t("line.byHandHint") : hint}</p></Swap>
            </div>
            <Reveal open={byHand} className="grid grid-cols-1 gap-4">
                <div className="grid grid-cols-[minmax(0,1fr)_88px] gap-3">
                    <Field label={t("line.ip")} error={errors.address}>
                        {(c) => <Input {...c} dir="ltr" inputMode="decimal" autoComplete="off" className={FIELD} placeholder="192.0.2.20" value={address} onChange={(e) => set(e.target.value, prefix)} />}
                    </Field>
                    <Field label={t("line.prefix")} error={errors.prefix}>
                        {(c) => <Input {...c} dir="ltr" inputMode="numeric" autoComplete="off" className={FIELD} placeholder="24" value={prefix} onChange={(e) => set(address, e.target.value)} />}
                    </Field>
                </div>
                <Field label={t("line.gateway")} hint={t("line.gatewayHint")} error={errors.gateway}>
                    {(c) => <Input {...c} dir="ltr" inputMode="decimal" autoComplete="off" className={FIELD} placeholder="192.0.2.1" value={config.static_gateway} onChange={(e) => onChange({ static_gateway: e.target.value })} />}
                </Field>
                {(withOutside || config.gateway_on_link || errors.gateway === t("lib:wan.error.gatewayOnLink")) && (
                    <label className="flex items-start gap-3 text-sm max-md:min-h-11 max-md:items-center">
                        <Checkbox className="mt-0.5" checked={config.gateway_on_link} onCheckedChange={(on) => onChange({ gateway_on_link: on === true })} />
                        <span><span className="block font-medium">{t("line.outside")}</span><span className="block text-text-secondary">{t("line.outsideHint")}</span></span>
                    </label>
                )}
            </Reveal>
        </div>
    )
}
