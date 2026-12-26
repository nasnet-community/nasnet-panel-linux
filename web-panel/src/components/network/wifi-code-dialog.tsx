import { useTranslation } from "react-i18next"
import { QRCodeSVG } from "qrcode.react"
import { Loader2 } from "lucide-react"
import { CopyableText } from "@/components/ui/copyable-text"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useWifiPassword } from "@/lib/queries/use-network"
import { joinCode } from "@/lib/wifi"
import type { AddedWifi } from "@/lib/types/network"

/** The code and the password of an added network, to hand to somebody. */
export function WifiCodeDialog({ network, onClose }: { network: AddedWifi; onClose: () => void }) {
    const { t } = useTranslation("router")
    const { data: code, isError } = useWifiPassword(network.id)
    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-[400px]">
                <DialogHeader className="border-0 pb-0 pe-8 text-start">
                    <DialogTitle className="leading-6"><bdi>{t("wifi.joinName", { name: network.ssid })}</bdi></DialogTitle>
                    <DialogDescription className="text-text-secondary">{t(isError ? "wifi.codeFailed" : "wifi.pointCamera")}</DialogDescription>
                </DialogHeader>
                {!code && !isError && <Loader2 aria-hidden className="mx-auto my-20 size-7 animate-spin text-text-secondary motion-reduce:animate-none" />}
                {code && (
                    <div className="grid justify-items-center gap-5">
                        <div className="rounded-xl border border-border bg-white p-3.5">
                            <QRCodeSVG value={joinCode({ ...code, hidden: network.hidden })} size={208} fgColor="#0f172a" bgColor="#ffffff" title={t("wifi.codeFor", { name: code.ssid })} />
                        </div>
                        <div className="flex items-center gap-2 text-sm"><span className="text-text-secondary">{t("wifi.password")}</span><CopyableText className="font-mono" text={code.psk} /></div>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    )
}
