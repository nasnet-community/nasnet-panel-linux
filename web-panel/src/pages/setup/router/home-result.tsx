import { useState } from "react"
import { Clock } from "lucide-react"
import { Alert, AlertDescription, AlertTitle, Button } from "@nasnet-community/ui"
import { Reveal } from "@/components/motion"
import { turnOnVPN } from "@/components/network/vpn-changes"
import { ChangeDialog } from "@/components/router/change-flow"
import type { Change } from "@/components/router/use-armed-change"
import { ChangePasswordDialog } from "@/components/settings/password-card"
import { getApiBaseUrl } from "@/lib/config"
import { panelSays } from "@/lib/panel-says"
import { useRetryVPN, useSetup } from "@/lib/queries"
import { useSaveVPNProfile, useVPNProfiles } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import type { VPNProfile } from "@/lib/types/network"
import type { SetupRun } from "@/lib/types/setup"
import { useAuthStore } from "@/store/auth-store"
import { CopyField, Note, TextButton } from "./parts"
import { clockText, useNow } from "./use-clock"
import type { HomeResult } from "./use-home-result"
import { VpnDialog, type VpnChoice } from "./vpn-dialog"
import { useWords } from "./words"

function NextTry({ at }: { at: number | null }) {
    const { t } = useWords()
    // A router with a wrong clock would say hours, so more than a few minutes counts as unknown.
    const left = (at ?? NaN) - useNow() / 1000
    if (!(left > 0 && left <= 600)) return <>{left <= 0 ? t("done.tryingNow") : t("done.keepsTrying")}</>
    return <span className="tabular-nums">{t("done.nextTry", { time: clockText(left) })}</span>
}

/** While the VPN isn't up: when it tries again, and what somebody can do. */
export function VPNHelp({ run, vpn }: { run: SetupRun; vpn: HomeResult["vpn"] }) {
    const { t } = useWords()
    const retry = useRetryVPN()
    const [ownVpn, setOwnVpn] = useState(false)
    const save = useSaveVPNProfile()
    const { refetch: readVpns } = useVPNProfiles(false)
    const [saving, setSaving] = useState(false)
    const [refused, setRefused] = useState("")
    // Stored but not in use yet, so another try changes it instead of adding one more.
    const [added, setAdded] = useState<VPNProfile | null>(null)
    const [change, setChange] = useState<Change | null>(null)

    const tryNow = () => retry.mutate(undefined, {
        onSuccess: () => void toast.success(t("done.tryingToast")),
        onError: (e) => void toast.error(panelSays(e.message)),
    })
    // Only the VPN: the setup may be weeks old by now, and sending it again would bring all of it back.
    const takeOwn = async ({ vpn, text }: VpnChoice) => {
        if (vpn.source === "nasnet") {
            setOwnVpn(false)
            tryNow()
            return
        }
        setSaving(true)
        setRefused("")
        try {
            const profile = await save.mutateAsync({ id: added?.id, name: vpn.name, ...(text || !added ? { raw: text } : { config: added.config }) })
            setAdded(profile)
            const vpns = await readVpns({ throwOnError: true })
            setOwnVpn(false)
            setChange({ ...turnOnVPN(profile, { profiles: vpns.data ?? [], strategy: "order", swap: true }), after: () => setAdded(null) })
        } catch (e) {
            setRefused(e instanceof Error && e.message ? panelSays(e.message) : t("review.noAnswer"))
        } finally {
            setSaving(false)
        }
    }

    return (
        <>
            <Reveal open={vpn.starting}><Note icon={Clock}>{t("done.connectsAlone")}</Note></Reveal>
            <Reveal open={!vpn.up && !vpn.starting}>
                <Alert variant="warning">
                    <Clock />
                    <AlertTitle>{vpn.busy ? t("done.tryingNow") : <NextTry at={vpn.own ? null : run.vpn.next_try_unix} />}</AlertTitle>
                    <AlertDescription>
                        {t("done.keeps")}
                        <span className="mt-2 flex flex-wrap gap-x-4">
                            <TextButton onClick={tryNow} disabled={retry.isPending || vpn.busy}>{t("done.tryNow")}</TextButton>
                            <TextButton onClick={() => { setRefused(""); setOwnVpn(true) }}>{t("done.ownVpn")}</TextButton>
                        </span>
                    </AlertDescription>
                </Alert>
            </Reveal>
            {ownVpn && (
                <VpnDialog
                    value={{ source: "own", name: added?.name ?? "", server: "", known: !!added }} text="" start="own" busy={saving} verdicts={[]} error={refused}
                    onClose={() => setOwnVpn(false)} onSave={(choice) => void takeOwn(choice)}
                />
            )}
            <ChangeDialog change={change} onClose={() => setChange(null)} />
        </>
    )
}

export function PanelAddress({ run }: { run: SetupRun }) {
    const { t } = useWords()
    const here = `${window.location.origin}${getApiBaseUrl()}`
    return <CopyField label={t("done.address")} value={run.panel_urls[0] ?? here} copyLabel={t("copy.address")} help={t(run.address_changes ? "done.bookmarkNew" : "done.bookmark")} />
}

/** Only while the panel still has the password of the installer. */
export function OwnPassword() {
    const { t } = useWords()
    const { data: view } = useSetup()
    const username = useAuthStore((s) => s.user?.username)
    const [open, setOpen] = useState(false)
    return (
        <>
            <Reveal open={!!view?.default_password}>
                <div className="flex items-center gap-4 border-t border-border pt-4 max-md:flex-col max-md:items-stretch max-md:gap-3">
                    <div className="flex-1">
                        <p className="font-semibold">{t("done.password")}</p>
                        <p className="text-sm text-text-secondary">{t("done.passwordText")}</p>
                    </div>
                    <Button variant="outline" className="max-md:h-11" onClick={() => setOpen(true)}>{t("done.passwordSet")}</Button>
                </div>
            </Reveal>
            <ChangePasswordDialog open={open} onOpenChange={setOpen} username={username} />
        </>
    )
}
