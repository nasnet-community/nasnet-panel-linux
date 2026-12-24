import { isMissing } from "@/components/dashboard/use-events-feed"
import { useHomeVPN } from "@/lib/queries"

/** False with an older backend, which has no VPN server to set up. */
export function useVPNServerSetting(enabled = true): boolean {
    const { data, error } = useHomeVPN({ poll: true, enabled })
    return enabled && (!!data || !isMissing(error))
}
