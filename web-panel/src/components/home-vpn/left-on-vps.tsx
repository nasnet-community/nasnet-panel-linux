import { useTranslation } from "react-i18next"
import { Server } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ltr } from "@/lib/net-format"
import { useForgetLeftOnVPS } from "@/lib/queries"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import { tell } from "./say"
import type { TabData } from "./types"

interface LeftOnVPSProps extends Pick<TabData, "open"> {
    left: NonNullable<HomeVPNView["left_on_vps"]>
}

/** A VPS nobody uses any more still has to be cleaned. Nothing else waits for it. */
export function LeftOnVPS({ left, open }: LeftOnVPSProps) {
    const { t } = useTranslation("homeVpn")
    const forget = useForgetLeftOnVPS()
    return (
        <div role="note" className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-border bg-surface px-4 py-3 md:px-6">
            <p className="grid min-w-0 flex-1 basis-80 grid-cols-[18px_minmax(0,1fr)] gap-3 text-sm text-pretty text-text-secondary">
                <Server aria-hidden className="mt-px size-[18px]" />{t("left.text", { address: ltr(left.address) })}
            </p>
            <div className="flex flex-wrap gap-2 max-md:w-full max-md:[&>button]:h-11 max-md:[&>button]:w-full">
                {left.command && <Button size="sm" variant="outline" onClick={() => open({ what: "left", ...left })}>{t("left.show")}</Button>}
                <Button size="sm" variant="ghost" loading={forget.isPending} onClick={() => void tell(forget.mutateAsync(), t("toast.leftHidden"))}>{t("left.hide")}</Button>
            </div>
        </div>
    )
}
