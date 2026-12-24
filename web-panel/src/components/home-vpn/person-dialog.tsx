import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@nasnet-community/ui"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { useHomeVPNLink } from "@/lib/queries"
import type { HomeVPNLink, HomeVPNPerson } from "@/lib/types/home-vpn"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { CopyIcon } from "@/pages/setup/server/parts"
import { useCopy } from "@/pages/setup/server/use-copy"
import { NumberedStep, QrCard } from "./connect"
import { reasonOf } from "./say"
import { SHEET } from "./styles"
import { useRemovePerson, useTurnPerson } from "./use-actions"

interface PersonDialogProps {
    person: HomeVPNPerson
    /** Somebody just added comes with it. */
    link?: HomeVPNLink
    onClose: () => void
}

/** One person's code, and whether it works. */
export function PersonDialog({ person, link: given, onClose }: PersonDialogProps) {
    const { t } = useTranslation("homeVpn")
    const { name } = person
    const read = useHomeVPNLink(given ? null : person.subscription_id)
    const link = given ?? read.data
    const { on, busy, turn } = useTurnPerson(person)
    const { busy: removing, remove } = useRemovePerson(person)
    const [asking, setAsking] = useState(false)
    const [copied, copy] = useCopy()

    // Asked in here: a second dialog on top would fight this one for the focus.
    if (asking) return (
        <ChangeDialog
            title={t("person.removeTitle", { name })}
            desc={t("person.removeSub")}
            save={t("person.remove", { name })}
            danger
            busy={removing}
            onSave={() => { if (!removing) void remove().then((gone) => { if (gone) onClose() }) }}
            onClose={() => setAsking(false)}
        >
            {null}
        </ChangeDialog>
    )

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent closeLabel={t("close")} className={`max-w-[640px] ${SHEET}`}>
                <div>
                    <DialogTitle className="pe-8 text-lg leading-6"><bdi>{name}</bdi></DialogTitle>
                    <DialogDescription className="mt-1 text-pretty text-text-secondary">{t("person.only", { name })}</DialogDescription>
                </div>
                <div className="grid gap-6 md:grid-cols-[264px_minmax(0,1fr)]">
                    <div className="flex items-start justify-center">
                        {link ? <QrCard value={link.link} label={t("person.qr", { name })} size={232} />
                            : read.isError ? (
                                <div role="alert" className="flex min-h-40 w-full flex-col items-center justify-center gap-3 rounded-xl border border-border p-4 text-center text-sm text-text-secondary">
                                    <span>{t("person.unread")} {reasonOf(read.error)}</span>
                                    <Button variant="outline" className="max-md:h-11" loading={read.isFetching} onClick={() => void read.refetch()}>{t("tryAgain")}</Button>
                                </div>
                            ) : <Skeleton className="size-[264px] rounded-xl" />}
                    </div>
                    <ol className="flex flex-col">
                        <NumberedStep n={1} title={t("person.app")}><Sub>{t("person.apps")}</Sub></NumberedStep>
                        <NumberedStep n={2} title={t("person.scan")}><Sub>{t("person.scanSub")}</Sub></NumberedStep>
                        <NumberedStep n={3} title={t("person.far")}>
                            <Sub>{t("person.farSub")}</Sub>
                            <Button variant="outline" className="mt-2.5 max-md:h-11" disabled={!link} onClick={() => { if (link) void copy(link.link, t("toast.linkCopied")) }}>
                                <CopyIcon copied={copied} />{t("person.copy")}
                            </Button>
                        </NumberedStep>
                    </ol>
                </div>
                <div className="flex items-center justify-between gap-4 border-y border-border py-4">
                    <div>
                        <p className="text-base leading-5 font-medium">{t("person.can", { name })}</p>
                        <p className="mt-0.5 text-sm text-pretty text-text-secondary">{t("person.canSub")}</p>
                    </div>
                    <Switch aria-label={t("person.can", { name })} checked={on} disabled={busy} onCheckedChange={turn} />
                </div>
                <DialogFooter className="mt-0 max-md:[&_button]:h-11 sm:items-center">
                    <Button variant="ghost" className="text-destructive-text hover:text-destructive-text sm:-ms-3 sm:me-auto" onClick={() => setAsking(true)}>{t("person.remove", { name })}</Button>
                    <Button onClick={onClose}>{t("done")}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

const Sub = ({ children }: { children: string }) => <p className="mt-0.5 text-sm text-pretty text-text-secondary">{children}</p>
