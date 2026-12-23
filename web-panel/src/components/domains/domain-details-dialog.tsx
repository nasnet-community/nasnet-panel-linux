import { useTranslation } from "react-i18next"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Badge } from "@/components/ui/badge"
import { Label } from "@/components/ui/label"
import type { SNI } from "@/lib/types"
import { intlLocale, isFarsi } from "@/i18n/format"

interface DomainDetailsDialogProps {
    domain: SNI | null
    open: boolean
    onOpenChange: (open: boolean) => void
}

export function DomainDetailsDialog({ domain, open, onOpenChange }: DomainDetailsDialogProps) {
    const { t } = useTranslation("certificates")
    if (!domain) return null
    const locale = isFarsi() ? intlLocale() : undefined

    const isExpired = domain.expires_at && domain.expires_at !== "0001-01-01T00:00:00Z"
        ? new Date(domain.expires_at) < new Date()
        : false

    const hasExpiry = domain.expires_at && domain.expires_at !== "0001-01-01T00:00:00Z"

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[500px]">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        {domain.name}
                        {domain.is_auto_issued && (
                            <Badge variant="default" className="text-xs">ACME</Badge>
                        )}
                        {domain.use_path_mode && !domain.is_auto_issued && (
                            <Badge variant="outline" className="text-xs">{t("domainDetails.pathMode")}</Badge>
                        )}
                    </DialogTitle>
                </DialogHeader>

                <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                        <div>
                            <Label className="text-xs text-muted-foreground">{t("domainForm.domain")}</Label>
                            <p className="text-sm font-mono mt-1" dir="ltr">{domain.domain}</p>
                        </div>
                        <div>
                            <Label className="text-xs text-muted-foreground">ALPN</Label>
                            <p className="text-sm font-mono mt-1" dir="ltr">{domain.alpn || "h2,http/1.1"}</p>
                        </div>
                    </div>

                    {hasExpiry && (
                        <div>
                            <Label className="text-xs text-muted-foreground">{t("domainDetails.certExpiry")}</Label>
                            <p className={`text-sm mt-1 ${isExpired ? "text-red-500 font-medium" : ""}`}>
                                {new Date(domain.expires_at).toLocaleString(locale)}
                                {isExpired && t("domainDetails.expiredSuffix")}
                            </p>
                        </div>
                    )}

                    {domain.is_auto_issued && (
                        <div className="grid grid-cols-2 gap-4">
                            <div>
                                <Label className="text-xs text-muted-foreground">{t("domainDetails.challengeType")}</Label>
                                <p className="text-sm mt-1">{domain.challenge_type || t("domainDetails.na")}</p>
                            </div>
                            <div>
                                <Label className="text-xs text-muted-foreground">{t("domainDetails.autoRenew")}</Label>
                                <p className="text-sm mt-1">{domain.auto_renew ? t("domainDetails.enabled") : t("domainDetails.disabled")}</p>
                            </div>
                        </div>
                    )}

                    {domain.issue_error && (
                        <div className="bg-red-50 dark:bg-red-900/20 p-3 rounded-lg">
                            <Label className="text-xs text-red-600 dark:text-red-400">{t("domainDetails.lastError")}</Label>
                            <p className="text-sm text-red-700 dark:text-red-300 mt-1 font-mono">{domain.issue_error}</p>
                        </div>
                    )}

                    {domain.use_path_mode ? (
                        <div className="space-y-3">
                            <div>
                                <Label className="text-xs text-muted-foreground">{t("domainDetails.certPath")}</Label>
                                <p className="text-sm font-mono mt-1 bg-muted/30 px-2 py-1 rounded" dir="ltr">{domain.cert_path}</p>
                            </div>
                            <div>
                                <Label className="text-xs text-muted-foreground">{t("domainDetails.keyPath")}</Label>
                                <p className="text-sm font-mono mt-1 bg-muted/30 px-2 py-1 rounded" dir="ltr">{domain.key_path}</p>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {domain.certificate && (
                                <div>
                                    <Label className="text-xs text-muted-foreground">{t("domainDetails.certificate")}</Label>
                                    <pre dir="ltr" className="text-xs font-mono mt-1 bg-muted/30 px-2 py-1.5 rounded max-h-[100px] overflow-auto whitespace-pre-wrap break-all">
                                        {domain.certificate.substring(0, 200)}...
                                    </pre>
                                </div>
                            )}
                            {domain.private_key && (
                                <div>
                                    <Label className="text-xs text-muted-foreground">{t("domainDetails.privateKey")}</Label>
                                    <p className="text-xs font-mono mt-1 bg-muted/30 px-2 py-1.5 rounded text-muted-foreground">
                                        {t("domainDetails.keyHidden")}
                                    </p>
                                </div>
                            )}
                        </div>
                    )}

                    <div className="grid grid-cols-2 gap-4 pt-2 border-t">
                        <div>
                            <Label className="text-xs text-muted-foreground">{t("domainDetails.created")}</Label>
                            <p className="text-xs mt-1">{new Date(domain.created_at).toLocaleString(locale)}</p>
                        </div>
                        <div>
                            <Label className="text-xs text-muted-foreground">{t("domainDetails.updated")}</Label>
                            <p className="text-xs mt-1">{new Date(domain.updated_at).toLocaleString(locale)}</p>
                        </div>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}
