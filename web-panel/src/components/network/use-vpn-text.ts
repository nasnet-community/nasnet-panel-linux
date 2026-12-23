import { useCallback, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { panelSays } from "@/lib/panel-says"
import { useParseVPNInput } from "@/lib/queries/use-network"
import type { Verdict, WireGuardConfig } from "@/lib/types/network"

/** A pasted or uploaded WireGuard config or link, read by the router's own parser. */
export function useVpnText({ onRead }: { onRead?: (config: WireGuardConfig) => void } = {}) {
    const { t } = useTranslation("router")
    const { mutateAsync, isPending } = useParseVPNInput()
    const [raw, setRaw] = useState("")
    const [config, setConfig] = useState<WireGuardConfig | null>(null)
    const [verdicts, setVerdicts] = useState<Verdict[]>([])
    const [error, setError] = useState("")
    const last = useRef(0)

    const forget = useCallback(() => {
        last.current++
        setConfig(null)
        setVerdicts([])
        setError("")
    }, [])

    const check = async (text: string) => {
        forget()
        if (!text.trim()) return
        const mine = last.current
        try {
            const res = await mutateAsync(text)
            if (mine !== last.current) return
            setConfig(res.config)
            setVerdicts(res.verdicts ?? [])
            onRead?.(res.config)
        } catch (e) {
            if (mine === last.current) setError(e instanceof Error ? panelSays(e.message) : t("vpnAdd.notWireguard"))
        }
    }

    const readFile = async (file: File) => {
        const text = await file.text()
        setRaw(text)
        await check(text)
    }

    const reset = () => {
        setRaw("")
        forget()
    }

    return { raw, setRaw, config, verdicts, error, reading: isPending, check, readFile, forget, reset }
}
