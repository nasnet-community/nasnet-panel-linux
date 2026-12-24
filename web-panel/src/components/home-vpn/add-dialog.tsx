import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { useAddHomeVPNPerson } from "@/lib/queries"
import { toast } from "@/lib/toast"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { TextField } from "@/pages/setup/server/parts"
import { reasonOf, sayFailed } from "./say"
import type { AddedPerson } from "./types"

/** One name, and the code comes right after. */
export function AddDialog({ onAdded, onClose }: { onAdded: (person: AddedPerson) => void; onClose: () => void }) {
    const { t } = useTranslation("homeVpn")
    const id = useId()
    const add = useAddHomeVPNPerson()
    const [name, setName] = useState("")
    const [error, setError] = useState<string>()

    const save = async () => {
        if (add.isPending) return
        const typed = name.trim()
        if (!typed) return setError(t("add.noName"))
        try {
            const person = await add.mutateAsync(typed)
            toast.success(t("toast.personAdded", { name: person.name }))
            onAdded(person)
        } catch (refused) {
            setError(reasonOf(refused))
            sayFailed(refused)
        }
    }

    return (
        <ChangeDialog title={t("people.add")} desc={t("add.sub")} save={t("add.save")} busy={add.isPending} onSave={() => void save()} onClose={onClose} className="md:max-w-[480px]">
            <TextField
                id={`${id}-name`}
                label={t("people.name")}
                help={t("add.help")}
                error={error}
                value={name}
                autoFocus
                autoComplete="off"
                maxLength={64}
                onChange={(e) => { setName(e.target.value); setError(undefined) }}
            />
        </ChangeDialog>
    )
}
