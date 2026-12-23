import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { ConnectionType } from "@/lib/types/setup"
import { ChangeDialog } from "./dialog"
import { Choice, Choices } from "./parts"
import { USUAL_PORT } from "./steps"

const TYPES: ConnectionType[] = ["vless_reality", "wireguard", "shadowsocks", "hysteria2"]

interface ConnectionDialogProps {
    current: ConnectionType
    /** The port the current type would get. */
    port: number
    hasDomain: boolean
    onSave: (type: ConnectionType) => void
    onClose: () => void
}

export function ConnectionDialog({ current, port, hasDomain, onSave, onClose }: ConnectionDialogProps) {
    const { t } = useTranslation("setupServer")
    const [type, setType] = useState(current)
    return (
        <ChangeDialog title={t("connection.title")} desc={t("connection.desc")} save={t("connection.use")} onSave={() => onSave(type)} onClose={onClose}>
            <Choices label={t("connection.title")}>
                {TYPES.map((option) => {
                    const off = option === "hysteria2" && !hasDomain
                    const about = off ? "connection.hysteria2Off" as const : `connection.${option}` as const
                    let tag: string | undefined
                    if (option === "vless_reality") tag = t("connection.recommended")
                    if (off) tag = t("connection.needsDomain")
                    return (
                        <Choice
                            key={option}
                            name="connection-type"
                            title={t(`type.${option}`)}
                            sub={t(about, { port: option === current && port ? port : USUAL_PORT[option] })}
                            tag={tag}
                            checked={type === option}
                            disabled={off}
                            onPick={() => setType(option)}
                        />
                    )
                })}
            </Choices>
        </ChangeDialog>
    )
}
