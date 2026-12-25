import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Download, RefreshCw } from "lucide-react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@nasnet-community/ui"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useHomeVPNLink } from "@/lib/queries"
import { qrFileName, qrPng, saveBlob } from "@/lib/qr-image"
import { toast } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { HomeVPNLink, HomeVPNPerson } from "@/lib/types/home-vpn"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { CopyIcon } from "@/pages/setup/server/parts"
import { useCopy } from "@/pages/setup/server/use-copy"
import { QrCard } from "./connect"
import { reasonOf } from "./say"
import { SHEET } from "./styles"
import { useReplaceLink } from "./use-actions"

interface PersonDialogProps {
    person: HomeVPNPerson
    /** Somebody just added comes with it. */
    link?: HomeVPNLink
    onClose: () => void
}

/** One person's code and link, ready to send, and a way to replace them. */
export function PersonDialog({ person, link: given, onClose }: PersonDialogProps) {
    const { t } = useTranslation("homeVpn")
    const { name } = person
    const read = useHomeVPNLink(given ? null : person.subscription_id)
    const [fresh, setFresh] = useState<HomeVPNLink>()
    const link = fresh ?? given ?? read.data
    const { busy, replace } = useReplaceLink(person)
    const [asking, setAsking] = useState(false)
    const [whole, setWhole] = useState(false)
    const [copied, copy] = useCopy()
    const code = useRef<HTMLDivElement>(null)
    // The question takes this dialog's place, and with it the way back to the button.
    const [opener] = useState(() => document.activeElement)
    // The new one would let them in again.
    const out = !person.on || !!person.stopped

    // Asked in here: a second dialog on top would fight this one for the focus.
    if (asking) return (
        <ChangeDialog
            title={t("person.replaceTitle", { name })}
            desc={t("person.replaceSub")}
            save={t("person.replaceDo")}
            busy={busy}
            className="md:max-w-[460px]"
            onSave={() => {
                if (busy) return
                void replace().then((next) => {
                    if (!next) return
                    setFresh(next)
                    setAsking(false)
                })
            }}
            onClose={() => setAsking(false)}
        >
            {person.shared ? <p className="text-sm text-pretty text-text-secondary">{t("person.replaceShared")}</p> : null}
        </ChangeDialog>
    )

    const saveImage = async () => {
        const drawn = code.current?.querySelector("svg")
        try {
            if (!drawn) throw new Error("no code")
            saveBlob(await qrPng(drawn), qrFileName(name))
            toast.success(t("toast.imageSaved"))
        } catch {
            toast.error(t("toast.imageFailed"))
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent
                closeLabel={t("close")}
                className={`max-w-[460px] ${SHEET}`}
                onCloseAutoFocus={(e) => {
                    if (!(opener instanceof HTMLElement) || !opener.isConnected) return
                    e.preventDefault()
                    opener.focus()
                }}
            >
                <div>
                    <DialogTitle className="pe-8 text-lg leading-6">{t("person.title", { name })}</DialogTitle>
                    <DialogDescription className="mt-1 text-pretty text-text-secondary">{t("person.only", { name })}</DialogDescription>
                </div>
                <div ref={code} className="flex justify-center">
                    {link ? <QrCard value={link.link} label={t("person.qr", { name })} size={220} />
                        : read.isError ? (
                            <div role="alert" className="flex min-h-40 w-full flex-col items-center justify-center gap-3 rounded-xl border border-border p-4 text-center text-sm text-text-secondary">
                                <span>{t("person.unread")} {reasonOf(read.error)}</span>
                                <Button variant="outline" className="max-md:h-11" loading={read.isFetching} onClick={() => void read.refetch()}>{t("tryAgain")}</Button>
                            </div>
                        ) : <Skeleton className="size-[254px] rounded-xl" />}
                </div>
                {link && (
                    <div className="flex items-start gap-2 rounded-md border border-border bg-surface-2 py-1 ps-3 pe-1">
                        <p dir="ltr" className={cn("min-w-0 flex-1 py-1.5 text-start font-mono text-xs leading-5 max-md:py-3", whole ? "break-all" : "truncate")}>{link.link}</p>
                        <Button size="sm" variant="ghost" className="shrink-0 max-md:h-11" aria-expanded={whole} onClick={() => setWhole(!whole)}>{t(whole ? "person.hide" : "person.show")}</Button>
                    </div>
                )}
                <div className="grid gap-2 sm:grid-cols-2">
                    <Button className="max-md:h-11" disabled={!link} onClick={() => { if (link) void copy(link.link, t("toast.linkCopied")) }}>
                        <CopyIcon copied={copied} />{t("person.copy")}
                    </Button>
                    <Button variant="outline" className="max-md:h-11" disabled={!link} onClick={() => void saveImage()}>
                        <Download aria-hidden />{t("person.saveImage")}
                    </Button>
                </div>
                <p className="-mt-1 text-center text-sm text-pretty text-text-secondary">{t("person.note")}</p>
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border pt-4">
                    <p className="min-w-[180px] flex-1 text-sm text-pretty text-text-secondary">{out ? t("person.replaceOff", { name }) : t("person.replaceNote")}</p>
                    <Button variant="outline" size="sm" className="max-md:h-11" disabled={!link || out} onClick={() => setAsking(true)}>
                        <RefreshCw aria-hidden />{t("person.replace")}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    )
}
