import { useState } from "react"
import { useTranslation } from "react-i18next"
import { ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { roleName, rolesFor, turnOnVPN } from "@/components/network/vpn-changes"
import { ChangeDialog } from "@/components/router/change-flow"
import { Segment } from "@/components/router/parts"
import { panelSays } from "@/lib/panel-says"
import { useSetVPNRole } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import type { VPNProfile, VPNRole } from "@/lib/types/network"

/** The role of a VPN that is on. Choosing another one trades places with whoever has it. */
export function RoleMenu({ vpn, on, disabled }: { vpn: VPNProfile & { role: VPNRole }; on: VPNProfile[]; disabled: boolean }) {
    const { t, i18n } = useTranslation("router")
    const set = useSetVPNRole()
    if (on.length < 2) return <p className="text-sm font-medium">{roleName(vpn.role)}</p>

    const choose = (role: VPNRole) => {
        if (role === vpn.role) return
        const other = on.find((p) => p.role === role)
        set.mutate({ id: vpn.id, role }, {
            onSuccess: () => toast.success(t("vpn.role.done", { name: vpn.name, role: roleName(role) }), {
                description: other && t("vpn.role.done", { name: other.name, role: roleName(vpn.role) }),
            }),
            onError: (error) => toast.error(t("line.failed"), { description: panelSays(error.message) }),
        })
    }
    return (
        <DropdownMenu dir={i18n.dir()}>
            <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="w-full max-w-36 justify-between max-md:h-11" disabled={disabled || set.isPending} aria-label={`${t("vpn.role.of", { name: vpn.name })}: ${roleName(vpn.role)}`}>
                    {roleName(vpn.role)}<ChevronDown aria-hidden className="size-3.5 text-text-secondary" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-80 max-w-[calc(100vw-2rem)]">
                <DropdownMenuLabel>{t("vpn.role.label")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={vpn.role} onValueChange={(role) => choose(role as VPNRole)}>
                    {rolesFor(on.length).map((role) => {
                        const holder = role === vpn.role ? undefined : on.find((p) => p.role === role)
                        return (
                            <DropdownMenuRadioItem key={role} value={role} className="items-start py-2">
                                <span className="min-w-0">
                                    <span className="block font-medium">{roleName(role)}</span>
                                    <span className="block text-xs text-text-secondary">{t(`vpn.role.hint.${role}`)}</span>
                                    {holder && <span className="mt-0.5 block text-xs text-text-secondary">{t("vpn.role.swaps", { name: holder.name })}</span>}
                                </span>
                            </DropdownMenuRadioItem>
                        )
                    })}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/** Turns a VPN on next to others that fail over, so it asks for its role. */
export function JoinDialog({ vpn, profiles, onClose }: { vpn: VPNProfile; profiles: VPNProfile[]; onClose: () => void }) {
    const { t } = useTranslation("router")
    const [role, setRole] = useState<VPNRole>()
    const roles = rolesFor(profiles.filter((p) => p.enabled && p.id !== vpn.id).length + 1)
    return (
        <ChangeDialog change={turnOnVPN(vpn, { profiles, strategy: "order", swap: false }, role)} onClose={onClose}>
            <div>
                <p aria-hidden className="mb-1.5 text-sm font-semibold">{t("vpn.role.label")}</p>
                <Segment size="lg" label={t("vpn.role.label")} value={role ?? vpn.next_role ?? roles.at(-1)!} options={roles.map((value) => ({ value, label: roleName(value) }))} onChange={setRole} />
            </div>
        </ChangeDialog>
    )
}
