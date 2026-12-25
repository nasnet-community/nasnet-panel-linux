import { useTranslation } from "react-i18next"
import { ltr } from "@/lib/net-format"
import { AddDialog } from "./add-dialog"
import { AddressDialog } from "./address-dialog"
import { CommandDialog } from "./command-dialog"
import { EditDialog } from "./edit-dialog"
import { PersonDialog } from "./person-dialog"
import { MovePort } from "./port-dialog"
import { RemoveDialog } from "./remove-dialog"
import { SiteDialog } from "./site-dialog"
import type { OpenDialog, TabData } from "./types"
import { useRetry } from "./use-actions"
import { WayDialog } from "./way-dialog"

interface DialogsProps extends Pick<TabData, "view" | "now" | "open" | "askLogin"> {
    dialog: OpenDialog | null
    close: () => void
}

export function Dialogs({ dialog, view, now, open, askLogin, close }: DialogsProps) {
    const { t } = useTranslation("homeVpn")
    const { retry } = useRetry({ askLogin })
    switch (dialog?.what) {
        case "add": return <AddDialog onAdded={(added) => open({ what: "person", id: added.subscription_id, added })} onClose={close} />
        case "address": return <AddressDialog view={view} domain={dialog.domain} onClose={close} />
        case "port": return <MovePort view={view} onClose={close} />
        case "way": return <WayDialog view={view} onClose={close} />
        case "site": return <SiteDialog view={view} onSaved={dialog.retry ? retry : undefined} onClose={close} />
        case "remove": return <RemoveDialog view={dialog.view} way={dialog.way} onClose={close} />
        case "left": return <CommandDialog title={t("left.title")} text={t("left.sub", { address: ltr(dialog.address) })} command={dialog.command} onClose={close} />
        case "edit": {
            const person = view.people.find((p) => p.subscription_id === dialog.id)
            return person ? <EditDialog key={dialog.id} person={person} turnOn={dialog.turnOn} now={now} onClose={close} /> : null
        }
        case "person": {
            const { id, added, link = added } = dialog
            const person = view.people.find((p) => p.subscription_id === id) ?? added
            return person ? <PersonDialog key={id} person={person} link={link} onClose={close} /> : null
        }
        default: return null
    }
}
