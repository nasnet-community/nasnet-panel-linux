import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { LoaderCircle, QrCode, RefreshCw } from "lucide-react"
import { Reveal } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { verdictsFromError } from "@/lib/api/network"
import { ltr } from "@/lib/net-format"
import { useHomeVPNSites, useSearchHomeVPNSites, useSetHomeVPNSite } from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { HomeVPNView, SiteFoundIn } from "@/lib/types/home-vpn"
import { cleanDomain, looksLikeDomain } from "@/pages/setup/server/address"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { Choice, Choices, TextButton, TextField } from "@/pages/setup/server/parts"
import { problemOf, reasonOf, sayFailed } from "./say"

interface Row {
    name: string
    found_in: SiteFoundIn
    ms: number | null
}

// No name anybody could type.
const TYPED = " "

interface SiteDialogProps {
    view: HomeVPNView
    onSaved?: () => void
    onClose: () => void
}

/** The sites that passed the check, or one somebody knows. */
export function SiteDialog({ view, onSaved, onClose }: SiteDialogProps) {
    const { t } = useTranslation("homeVpn")
    const id = useId()
    const sites = useHomeVPNSites({ poll: true })
    const search = useSearchHomeVPNSites()
    const save = useSetHomeVPNSite()
    const current = view.site?.name ?? ""
    const [pick, setPick] = useState(current)
    const [typed, setTyped] = useState("")
    const [error, setError] = useState<string>()

    const found = sites.data?.found ?? []
    const used: Row[] = view.site ? [found.find((s) => s.name === current) ?? { ...view.site, ms: null }] : []
    const rows = [...used, ...found.filter((s) => s.name !== current)]
    const looking = search.isPending || sites.data?.state === "running"
    const own = pick === TYPED
    const name = own ? cleanDomain(typed) : pick

    const look = () => void search.mutateAsync().catch(sayFailed)
    const press = async () => {
        if (save.isPending) return
        if (own && !looksLikeDomain(name)) return setError(t(name ? "address.wrong" : "site.empty"))
        try {
            await save.mutateAsync(name)
            toast.success(t("toast.sitePaired", { site: ltr(name) }))
            onSaved?.()
            onClose()
        } catch (refused) {
            const badName = verdictsFromError(refused).length > 0
            if (own) setError(badName ? t("address.wrong") : problemOf(refused).code === "no_site" ? t("site.unfit") : reasonOf(refused))
            sayFailed(refused)
        }
    }
    const newCodes = view.people.length > 0 && name !== current && found.some((s) => s.name === name && !s.keeps) && (
        <p className="grid grid-cols-[16px_minmax(0,1fr)] gap-2.5 text-sm text-pretty text-text-secondary">
            <QrCode aria-hidden className="mt-0.5 size-4 text-muted-foreground" />{t("site.newCodes")}
        </p>
    )
    const where = (s: Row) => t(`site.${s.found_in}`) + (s.ms === null ? "" : `${t("comma")}${t("site.ms", { ms: Math.round(s.ms) })}`)

    return (
        <ChangeDialog
            title={t("site.title")}
            desc={`${t("site.sub")}${found.length ? ` ${t("site.passed")}` : ""}`}
            save={t("site.save")}
            busy={save.isPending}
            disabled={!pick || name === current}
            onSave={() => void press()}
            onClose={onClose}
            className="md:max-w-[520px]"
            extra={(
                <Button type="button" variant="outline" className="max-sm:w-full" disabled={looking} onClick={look}>
                    <RefreshCw aria-hidden />{t(sites.data?.state === "done" ? "site.again" : "site.look")}
                </Button>
            )}
        >
            <Choices label={t("fact.site")}>
                {rows.map((s) => (
                    <Choice
                        key={s.name}
                        name={id}
                        title={ltr(s.name)}
                        sub={where(s)}
                        tag={s.name === current ? t("inUse") : undefined}
                        checked={pick === s.name}
                        onPick={() => setPick(s.name)}
                    >
                        {pick === s.name && newCodes}
                    </Choice>
                ))}
                <Choice name={id} title={t("site.own")} sub={t("site.ownSub")} checked={own} onPick={() => setPick(TYPED)}>
                    <TextField
                        id={`${id}-site`}
                        label={t("site.name")}
                        error={error}
                        mono
                        inputMode="url"
                        autoCapitalize="none"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="www.example.ir"
                        value={typed}
                        onChange={(e) => { setTyped(e.target.value); setError(undefined) }}
                    />
                    {own && newCodes && <div className="mt-3">{newCodes}</div>}
                </Choice>
            </Choices>
            <div role="status" className="empty:hidden">
                <Reveal open={looking} className="flex items-center gap-2 text-sm text-text-secondary">
                    <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />{t("site.looking")}
                </Reveal>
                {!looking && sites.data?.state === "done" && !found.length && <p className="text-sm text-text-secondary">{t("site.none")}</p>}
                {sites.isError && <p className="text-sm text-text-secondary">{t("site.unread")} <TextButton onClick={() => void sites.refetch()}>{t("tryAgain")}</TextButton></p>}
            </div>
        </ChangeDialog>
    )
}
