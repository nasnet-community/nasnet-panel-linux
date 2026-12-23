import { Trans, useTranslation } from "react-i18next"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { isCellular, isRadio } from "@/lib/router-ports"
import type { NetworkInterfaceView } from "@/lib/types/network"

export function portWord(port: NetworkInterfaceView): string {
    if (!port.present) return "gone"
    if (isRadio(port)) return "wifi"
    if (isCellular(port)) return "sim"
    if (port.source.startsWith("tether_")) return "phone"
    return port.carrier ? "cable" : "noCable"
}

/** "enp4s0, no cable" */
export function PortText({ port }: { port: NetworkInterfaceView }) {
    const { t } = useTranslation("router")
    return (
        <span>
            <Trans t={t} i18nKey="ports.option" values={{ port: port.if_name, state: t(`ports.is.${portWord(port)}`) }} components={{ p: <span className="font-mono" dir="ltr" /> }} />
        </span>
    )
}

interface Props {
    id?: string
    ports: NetworkInterfaceView[]
    value: number | null
    onChange: (id: number) => void
    placeholder?: string
}

export function PortSelect({ ports, value, onChange, placeholder, ...aria }: Props) {
    const { i18n } = useTranslation()
    const picked = ports.find((p) => p.id === value)
    return (
        <Select dir={i18n.dir()} value={value === null ? "" : String(value)} onValueChange={(v) => onChange(Number(v))}>
            <SelectTrigger className="h-11! w-full" {...aria}>
                <SelectValue placeholder={placeholder}>{picked && <PortText port={picked} />}</SelectValue>
            </SelectTrigger>
            <SelectContent>
                {ports.map((p) => <SelectItem key={p.key} value={String(p.id)} className="max-md:min-h-11"><PortText port={p} /></SelectItem>)}
            </SelectContent>
        </Select>
    )
}
