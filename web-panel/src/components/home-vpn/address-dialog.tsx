import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { verdictsFromError } from "@/lib/api/network"
import { ltr } from "@/lib/net-format"
import { useSetHomeVPNHost } from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { HomeVPNView } from "@/lib/types/home-vpn"
import { cleanDomain, looksLikeDomain } from "@/pages/setup/server/address"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { CheckList, CheckRow, Choice, Choices, TextField } from "@/pages/setup/server/parts"
import { reasonOf, sayFailed } from "./say"

/** The address in every code: the public IP, or an own domain that can follow it. */
export function AddressDialog({ view, domain: startsOwn = false, onClose }: { view: HomeVPNView; domain?: boolean; onClose: () => void }) {
    const { t } = useTranslation("homeVpn")
    const id = useId()
    const save = useSetHomeVPNHost()
    // Saving changes the view, and the address people had is still worth telling.
    const [before] = useState(() => ({ host: view.host, ip: view.own_domain ? view.address_changed?.to : view.host }))
    const [own, setOwn] = useState(view.own_domain || startsOwn)
    const [domain, setDomain] = useState(view.own_domain ? view.host : "")
    const [error, setError] = useState<string>()
    // Saved already, but the name doesn't lead here yet.
    const [astray, setAstray] = useState("")
    const ip = before.ip && ltr(before.ip)

    const press = async () => {
        if (save.isPending) return
        const host = own ? cleanDomain(domain) : ""
        if (own && !looksLikeDomain(host)) return setError(t(host ? "address.wrong" : "address.empty"))
        const now = view.own_domain ? view.host : ""
        if (host === now && !astray) return onClose()
        try {
            const { verdicts } = await save.mutateAsync(host)
            if (host && verdicts.some((v) => v.level === "warn")) {
                setAstray(host)
                return void toast.warning(t("toast.addressSaved"), { description: t("address.astray") })
            }
            toast.success(t("toast.addressSaved"))
            onClose()
        } catch (refused) {
            const badName = verdictsFromError(refused).some((v) => v.field === "vpn_server.host")
            if (own) setError(badName ? t("address.wrong") : reasonOf(refused))
            sayFailed(refused)
        }
    }

    const pick = (next: boolean) => { setOwn(next); setError(undefined); setAstray("") }
    const waits = own && astray === cleanDomain(domain) && !!astray
    return (
        <ChangeDialog
            title={t("address.title")}
            desc={t("address.sub")}
            save={t(waits ? "address.check" : own ? "address.useDomain" : "address.useIP")}
            busy={save.isPending}
            closeText={waits ? t("done") : undefined}
            onSave={() => void press()}
            onClose={onClose}
        >
            <Choices label={t("fact.address")}>
                <Choice name={id} title={t("way.public_ip")} sub={ip ? t("address.ipSub", { ip }) : t("address.ipSubAny")} checked={!own} onPick={() => pick(false)} />
                <Choice name={id} title={t("address.own")} sub={t("address.ownSub")} checked={own} onPick={() => pick(true)}>
                    <TextField
                        id={`${id}-domain`}
                        label={t("address.domain")}
                        error={error}
                        mono
                        inputMode="url"
                        autoCapitalize="none"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="vpn.example.com"
                        value={domain}
                        onChange={(e) => { setDomain(e.target.value); setError(undefined) }}
                    />
                    {waits && (
                        <CheckList className="mt-1">
                            <CheckRow state="warn" title={t("address.astray")} sub={ip ? t("address.pointTo", { ip }) : t("address.point")} />
                        </CheckList>
                    )}
                </Choice>
            </Choices>
            {view.people.some((p) => !p.needs_new_code) && <p className="text-sm text-pretty text-text-secondary">{t("address.oldCodes", { host: ltr(before.host) })}</p>}
        </ChangeDialog>
    )
}
