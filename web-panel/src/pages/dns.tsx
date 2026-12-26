import { useTranslation } from "react-i18next"
import { TriangleAlert } from "lucide-react"
import { Loaded, Reveal } from "@/components/motion"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Skeleton } from "@/components/ui/skeleton"
import { DnsExtrasCard } from "@/components/network/dns-extras-card"
import { DnsRecordsCard } from "@/components/network/dns-records-card"
import { DnsServersCard } from "@/components/network/dns-servers-card"
import { DnsTestCard } from "@/components/network/dns-test-card"
import { RouterFrame, type RouterData } from "@/components/router/router-frame"
import { useDNS, useDNSStatus } from "@/lib/queries/use-dns"

export default function DNSPage() {
    const { t } = useTranslation("layout")
    return (
        <RouterFrame title={t("nav.dns")}>
            {(data) => <Names data={data} />}
        </RouterFrame>
    )
}

function Names({ data: { interfaces } }: { data: RouterData }) {
    const { t } = useTranslation("dns")
    const dns = useDNS()
    const status = useDNSStatus(!!dns.data?.home)

    if (dns.isLoading) return <Loaded ready={false} skeleton={<Skeleton className="h-96 w-full" />} />
    const view = dns.data
    if (!view) return <Warning>{t("readError")} {dns.error?.message}</Warning>
    if (!view.home) return <Warning>{t("noHome")}</Warning>

    const live = status.data
    return (
        <Loaded ready className="space-y-6">
            <Reveal open={!!live && !live.resolver_running}><Warning>{t("resolverDown")}</Warning></Reveal>
            <Reveal open={status.isError}><Warning>{t("statusError")}</Warning></Reveal>
            <Reveal open={!!live?.guest_names_down}><Warning>{t("guestNamesDown")}</Warning></Reveal>
            <Reveal open={!!live?.wifi_names_down}><Warning>{t("wifiNamesDown")}</Warning></Reveal>
            <Reveal open={!view.vpn}><Warning>{t("vpnDown")}</Warning></Reveal>
            <Reveal open={!!live?.domestic_over_vpn}><Warning>{t("domesticOverVpn")}</Warning></Reveal>
            <DnsServersCard view={view} status={live} interfaces={interfaces} />
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
                <div className="grid gap-6">
                    <DnsTestCard providers={view.providers} />
                    <DnsRecordsCard records={view.records} />
                </div>
                <DnsExtrasCard view={view} />
            </div>
        </Loaded>
    )
}

function Warning({ children }: { children: React.ReactNode }) {
    return (
        <Alert variant="warning">
            <TriangleAlert className="h-4 w-4" />
            <AlertDescription>{children}</AlertDescription>
        </Alert>
    )
}
