import { useEffect, useEffectEvent, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNow } from "@/components/dashboard/use-clock"
import { Dialogs } from "@/components/home-vpn/dialogs"
import { LeftOnVPS } from "@/components/home-vpn/left-on-vps"
import { NotSetUp } from "@/components/home-vpn/not-set-up"
import { reasonOf } from "@/components/home-vpn/say"
import { atWork, inSetup, kindOf } from "@/components/home-vpn/story"
import { VPNServerTab } from "@/components/home-vpn/tab"
import type { OpenDialog, TabData } from "@/components/home-vpn/types"
import { Loaded } from "@/components/motion"
import { RouterFrame, type RouterData } from "@/components/router/router-frame"
import { QueryError } from "@/components/ui/query-error"
import { Skeleton } from "@/components/ui/skeleton"
import { useIsMobile } from "@/hooks/use-is-mobile"
import { useHomeVPN, useHomeVPNRun, useNetworkOverview } from "@/lib/queries"
import { toast } from "@/lib/toast"
import type { HomeVPNRun, HomeVPNView } from "@/lib/types/home-vpn"

export default function VPNServerPage() {
    const { t } = useTranslation("homeVpn")
    return <RouterFrame title={t("title")}>{(router) => <VPNServer {...router} />}</RouterFrame>
}

/** People away from home, and how they get in. */
function VPNServer({ state: network, interfaces }: RouterData) {
    const { t } = useTranslation("homeVpn")
    const { data: view, error, isFetching, refetch, dataUpdatedAt } = useHomeVPN({ poll: true })
    const run = useSetupRun(view)
    const { data: overview } = useNetworkOverview(!!view && view.state !== "not_set_up")
    const phone = useIsMobile()
    const now = useNow(5000)
    const [login, askLogin] = useState(false)
    // Up here, so what a removal leaves to do is still there when the page isn't.
    const [dialog, open] = useState<OpenDialog | null>(null)
    useFinished(run.data, open)

    if (!view && error) return <QueryError title={t("unread")} description={reasonOf(error)} onRetry={() => void refetch()} isRetrying={isFetching} />
    if (!view) return <Loaded ready={false} skeleton={<Skeleton className="h-96 w-full" />} />

    const kind = kindOf(view, run.data)
    const data: TabData = {
        kind: login && kind === "failed" ? "needs_login" : kind,
        view, run: run.data, runFailed: run.isError, overview, interfaces, network, phone, now, readAt: dataUpdatedAt,
        refresh: async () => {
            const { data: fresh, isError } = await refetch()
            return isError ? undefined : fresh
        },
        open, askLogin,
    }
    return (
        <>
            {view.left_on_vps && <LeftOnVPS left={view.left_on_vps} open={open} />}
            {view.state === "not_set_up" ? <NotSetUp view={view} /> : <VPNServerTab data={data} />}
            <Dialogs dialog={dialog} view={view} now={now} open={open} askLogin={askLogin} close={() => open(null)} />
        </>
    )
}

/** The job, while there is one. Somebody else may have started it again, so a new state asks once more. */
function useSetupRun(view: HomeVPNView | undefined) {
    const { state, stopped } = view ?? {}
    const wanted = inSetup(view) || !!stopped
    // One that was seen at work is followed to its end, also when the view knows of it first.
    const going = atWork(useHomeVPNRun({ enabled: false }).data)
    const run = useHomeVPNRun({ poll: true, enabled: wanted || going })
    const { refetch } = run
    useEffect(() => {
        if (wanted) void refetch({ cancelRefetch: false })
    }, [wanted, state, stopped, refetch])
    return run
}

/** Tells when the setup got through while somebody watched, and hands over the first code. */
function useFinished(run: HomeVPNRun | undefined, open: (dialog: OpenDialog) => void) {
    const { t } = useTranslation("homeVpn")
    const wasAtWork = useRef(false)
    const phase = run?.phase
    const working = atWork(run)
    const tell = useEffectEvent(() => {
        const result = run?.result
        toast.success(t("working.title"), result ? {
            action: { label: t("people.codeFor", { name: result.name }), onClick: () => open({ what: "person", id: result.subscription_id, link: result }) },
        } : undefined)
    })
    useEffect(() => {
        if (wasAtWork.current && phase === "done") tell()
        wasAtWork.current = working
    }, [phase, working])
}
