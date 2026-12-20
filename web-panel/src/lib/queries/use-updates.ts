import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { updatesApi, type ApplyRequest, type UpdateCheck } from "@/lib/api/updates"
import { toast } from "@/lib/toast"
import i18n from "@/i18n"
import { intlLocale, isFarsi } from "@/i18n/format"
import { queryKeys } from "./keys"

/** Settings → Updates. Polls faster while a job runs. */
export function useUpdates() {
    return useQuery({
        queryKey: queryKeys.updates(),
        queryFn: () => updatesApi.status(),
        staleTime: 10_000,
        refetchInterval: q => (q.state.data?.job && q.state.data.job.phase !== "done" ? 3_000 : 60_000),
    })
}

function useRefresh() {
    const qc = useQueryClient()
    return () => {
        void qc.invalidateQueries({ queryKey: queryKeys.settingsStatus() })
        return qc.invalidateQueries({ queryKey: queryKeys.updates() })
    }
}

export function checkToast(c: UpdateCheck) {
    if (c.error) return toast.warning(i18n.t("lib:toast.updates.updateCheckFailed"), { description: c.error })
    if (c.available && c.latest) return toast.info(i18n.t("lib:toast.updates.available", { version: c.latest.version }), { description: i18n.t("lib:toast.updates.availableDesc") })
    if (c.blocked) return toast.info(i18n.t("lib:toast.updates.blocked", { version: c.latest?.version }), { description: c.blocked })
    return toast.success(i18n.t("lib:toast.updates.upToDate"), { description: c.latest?.version ? i18n.t("lib:toast.updates.newest", { version: c.latest.version, channel: c.channel }) : i18n.t("lib:toast.updates.newestThis", { channel: c.channel }) })
}

export function useCheckUpdates() {
    const refresh = useRefresh()
    return useMutation({
        mutationFn: () => updatesApi.check(),
        onSuccess: c => { checkToast(c); return refresh() },
        onError: (e: Error) => toast.error(i18n.t("lib:toast.updates.updateCheckFailed"), { description: e.message }),
    })
}

/** Starts an update, or schedules it when at is set. */
export function useApplyUpdate() {
    const refresh = useRefresh()
    return useMutation({
        mutationFn: (req: ApplyRequest) => updatesApi.apply(req),
        onSuccess: res => {
            if (res.schedule) {
                const at = new Date(res.schedule.at)
                const locale = isFarsi() ? intlLocale() : []
                toast.info(i18n.t("lib:toast.updates.scheduled", { time: at.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) }), {
                    description: i18n.t("lib:toast.updates.scheduledDesc", { date: at.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" }) }),
                })
            }
            return refresh()
        },
        onError: (e: Error) => toast.error(i18n.t("lib:toast.updates.updateNotStarted"), { description: e.message }),
    })
}

export function useCancelSchedule() {
    const refresh = useRefresh()
    return useMutation({
        mutationFn: () => updatesApi.cancelSchedule(),
        onSuccess: s => { toast.success(i18n.t("lib:toast.updates.scheduledUpdateCancelled"), { description: i18n.t("lib:toast.updates.cancelledDesc", { version: s.version }) }); return refresh() },
        onError: (e: Error) => toast.error(i18n.t("lib:toast.updates.cancelFailed"), { description: e.message }),
    })
}

export function useRollback() {
    const refresh = useRefresh()
    return useMutation({
        mutationFn: () => updatesApi.rollback(),
        onSuccess: () => refresh(),
        onError: (e: Error) => toast.error(i18n.t("lib:toast.updates.rollbackNotStarted"), { description: e.message }),
    })
}
