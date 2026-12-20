import { useState } from "react"
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogTrigger,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { toast } from "@/lib/toast"
import { updateGeoFiles } from "@/lib/api/nodes"
import { Globe, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { useTranslation } from "react-i18next"

interface GeofilesDialogProps {
    nodeId: number
    isOnline: boolean
    onRefresh?: () => void
    /** Optional trigger element. If omitted, renders a default icon button. */
    trigger?: React.ReactNode
    /** Controlled open state (for use without trigger, e.g. from dropdown menus). */
    open?: boolean
    /** Controlled open state callback. */
    onOpenChange?: (open: boolean) => void
}

const regions = [
    {
        id: "iran",
        label: "Iran",
        flag: "\u{1F1EE}\u{1F1F7}",
        description: "chocolate4u/Iran-v2ray-rules",
    },
    {
        id: "china",
        label: "China",
        flag: "\u{1F1E8}\u{1F1F3}",
        description: "Loyalsoldier/v2ray-rules-dat",
    },
    {
        id: "russia",
        label: "Russia",
        flag: "\u{1F1F7}\u{1F1FA}",
        description: "v2fly/geoip + domain-list-community",
    },
    {
        id: "custom",
        label: "Custom",
        flag: "",
        description: "",
    },
] as const

export function GeofilesDialog({
    nodeId,
    isOnline,
    onRefresh,
    trigger,
    open: controlledOpen,
    onOpenChange: controlledOnOpenChange,
}: GeofilesDialogProps) {
    const { t } = useTranslation("node")
    const [internalOpen, setInternalOpen] = useState(false)
    const isControlled = controlledOpen !== undefined
    const open = isControlled ? controlledOpen : internalOpen
    const setOpen = isControlled ? controlledOnOpenChange! : setInternalOpen

    const [selectedRegion, setSelectedRegion] = useState<string>("iran")
    const [customGeoIPURL, setCustomGeoIPURL] = useState("")
    const [customGeoSiteURL, setCustomGeoSiteURL] = useState("")
    const [updating, setUpdating] = useState(false)

    const handleUpdate = async () => {
        if (!selectedRegion) return

        if (selectedRegion === "custom") {
            if (!customGeoIPURL || !customGeoSiteURL) {
                toast.error(t("geofiles.bothRequired"))
                return
            }
        }

        setUpdating(true)
        try {
            const res = await updateGeoFiles(nodeId, {
                region: selectedRegion,
                ...(selectedRegion === "custom" && {
                    custom_geoip_url: customGeoIPURL,
                    custom_geosite_url: customGeoSiteURL,
                }),
            })
            if (res.success) {
                toast.success(res.data?.message || t("geofiles.updated"))
                setOpen(false)
                onRefresh?.()
            } else {
                toast.error(res.error || t("geofiles.failed"))
            }
        } catch {
            toast.error(t("geofiles.unexpected"))
        } finally {
            setUpdating(false)
        }
    }

    const dialogContent = (
        <DialogContent className="max-w-md">
            <DialogHeader>
                <DialogTitle>{t("geofiles.title")}</DialogTitle>
                <DialogDescription>
                    {t("geofiles.description")}
                </DialogDescription>
            </DialogHeader>

            <div className="space-y-3">
                {regions.map((region) => (
                    <button
                        key={region.id}
                        onClick={() => setSelectedRegion(region.id)}
                        className={cn(
                            "w-full flex items-center gap-3 px-4 py-3 rounded-lg border text-start transition-all",
                            selectedRegion === region.id
                                ? "border-primary bg-primary/5 ring-1 ring-primary/20"
                                : "border-border/50 hover:border-border hover:bg-muted/30"
                        )}
                    >
                        <span className="text-xl w-7 text-center shrink-0">
                            {region.flag || <Globe className="w-5 h-5 text-muted-foreground inline" />}
                        </span>
                        <div className="min-w-0">
                            <div className="font-medium text-sm">{t(`geofiles.regions.${region.id}`)}</div>
                            <div className="text-[12px] text-muted-foreground truncate" dir={region.description ? "ltr" : undefined}>
                                {region.description || t("geofiles.customDescription")}
                            </div>
                        </div>
                    </button>
                ))}
            </div>

            {selectedRegion === "custom" && (
                <div className="space-y-3 animate-in fade-in slide-in-from-top-2 duration-200">
                    <div className="space-y-1.5">
                        <Label htmlFor="geoip-url" className="text-xs">GeoIP URL</Label>
                        <Input
                            id="geoip-url"
                            placeholder="https://example.com/geoip.dat"
                            value={customGeoIPURL}
                            onChange={(e) => setCustomGeoIPURL(e.target.value)}
                            className="text-sm"
                        />
                    </div>
                    <div className="space-y-1.5">
                        <Label htmlFor="geosite-url" className="text-xs">GeoSite URL</Label>
                        <Input
                            id="geosite-url"
                            placeholder="https://example.com/geosite.dat"
                            value={customGeoSiteURL}
                            onChange={(e) => setCustomGeoSiteURL(e.target.value)}
                            className="text-sm"
                        />
                    </div>
                </div>
            )}

            <Button
                onClick={handleUpdate}
                disabled={updating || !selectedRegion}
                className="w-full"
            >
                {updating ? (
                    <>
                        <Loader2 className="w-4 h-4 me-2 animate-spin" />
                        {t("geofiles.updating")}
                    </>
                ) : (
                    <>
                        <Globe className="w-4 h-4 me-2" />
                        {t("geofiles.title")}
                    </>
                )}
            </Button>
        </DialogContent>
    )

    // Controlled mode (no trigger needed)
    if (isControlled) {
        return (
            <Dialog open={open} onOpenChange={setOpen}>
                {dialogContent}
            </Dialog>
        )
    }

    // Trigger mode
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                {trigger || (
                    <button
                        disabled={!isOnline}
                        className="text-muted-foreground/50 group-hover:text-indigo-500 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                        title={isOnline ? t("geofiles.title") : t("xrayVersion.nodeOffline")}
                    >
                        <Globe className="w-4 h-4" />
                    </button>
                )}
            </DialogTrigger>
            {dialogContent}
        </Dialog>
    )
}
