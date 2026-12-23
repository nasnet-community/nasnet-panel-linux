import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Reveal } from "@/components/motion"
import type { ServerSetupAddress } from "@/lib/types/setup"
import { AddressFields } from "./address-fields"
import { ChangeDialog } from "./dialog"
import { DomainRecord } from "./domain-record"
import { useAddress, type AddressDraft, type AddressError } from "./use-address"

interface AddressDialogProps {
    address: AddressDraft
    onSave: (address: ServerSetupAddress) => void
    onClose: () => void
    /** The new address is being saved. */
    saving?: boolean
    /** For a server that already works. */
    desc?: string
}

export function AddressDialog({ address: start, onSave, onClose, saving = false, desc }: AddressDialogProps) {
    const { t } = useTranslation("setupServer")
    const [draft, setDraft] = useState(start)
    const [error, setError] = useState<AddressError | null>(null)
    const address = useAddress(draft)
    const outcome = address.outcome()
    const save = () => {
        if (saving) return
        if (typeof outcome === "string") {
            if (address.domain.state === "failed") address.domain.again()
        } else if ("error" in outcome) {
            setError(outcome.error)
        } else {
            onSave(outcome.address)
        }
    }
    return (
        <ChangeDialog
            title={t("address.dialog")}
            desc={desc ?? t("address.lead")}
            save={t("address.use")}
            onSave={save}
            onClose={onClose}
            busy={saving || (outcome === "wait" && address.domain.state !== "failed")}
            disabled={outcome === "problem"}
        >
            <AddressFields
                id="dialog"
                address={address}
                error={error}
                certificate={!desc}
                onChange={(next) => { setError(null); setDraft((old) => ({ ...old, ...next })) }}
            />
            <Reveal open={address.kind === "domain" && !!address.problem && !!address.domain.result}>
                {address.domain.result ? <DomainRecord check={address.domain.result} ip={address.known} /> : null}
            </Reveal>
        </ChangeDialog>
    )
}
