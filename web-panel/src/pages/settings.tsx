import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { useLocation, useNavigate, useParams } from "react-router"
import { ArrowLeft, Bell, ChevronRight, TriangleAlert } from "lucide-react"
import { AlertRulesCard } from "@/components/alerts/alert-rules-card"
import { useTranslation } from "react-i18next"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@nasnet-community/ui"
import i18n from "@/i18n"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useIsMobile } from "@/hooks/use-is-mobile"
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes"
import { useMode } from "@/lib/queries"
import { useSettings, useSettingsStatus } from "@/lib/queries/use-settings"
import { flattenSettings } from "@/lib/domain/setting"
import { EASY_CARDS, cardById, cardsIn, sectionNote, sectionsFor, type Ctx, type SectionDef, type SectionId } from "@/components/settings/catalog"
import { SettingsPageProvider, type Draft } from "@/components/settings/settings-card"
import { CardView } from "@/components/settings/card-view"
import { DangerZone } from "@/components/settings/danger-zone"
import { EasySettings } from "@/components/settings/easy-settings"
import { RouterSettings } from "@/components/settings/router-settings"
import { RouterDangerZone } from "@/components/settings/router-danger-zone"
import { SettingsHeader } from "@/components/settings/settings-header"
import { cn } from "@/lib/utils"

const DANGER = {
    id: "danger" as const,
    get title() { return i18n.t("settings:page.danger.title") },
    icon: TriangleAlert,
    get description() { return i18n.t("settings:page.danger.description") },
}

// Alert rules: not catalog settings, so a tab of their own like Danger zone.
const ALERTS = {
    id: "alerts" as const,
    get title() { return i18n.t("settings:page.alerts.title") },
    icon: Bell,
    get description() { return i18n.t("settings:page.alerts.description") },
}

function DangerCards() {
    return (
        <>
            <DangerZone />
            <RouterDangerZone />
        </>
    )
}
type PageSection = SectionId | "danger" | "alerts"

/** Scrolls a card into view and rings it for a moment. */
function flashCard(id: string) {
    const el = document.getElementById(`group-${id}`)
    if (!el) return false
    window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 24, behavior: "smooth" })
    el.animate(
        [{ boxShadow: "0 0 0 2px var(--ring)" }, { boxShadow: "0 0 0 2px var(--ring)", offset: 0.4 }, { boxShadow: "0 0 0 2px transparent" }],
        { duration: 1800, easing: "ease-out" },
    )
    return true
}

export default function SettingsRoute() {
    const { section: param } = useParams<{ section?: string }>()
    const { t } = useTranslation("settings")
    const location = useLocation()
    const navigate = useNavigate()
    const phone = useIsMobile()
    const { role, mode } = useMode()
    const sections = sectionsFor(role)
    // Easy is one short list; a section's own address still opens the full page.
    const easy = mode === "easy" && !param
    const { data: grouped, isLoading, refetch } = useSettings()
    const { data: status } = useSettingsStatus()
    const values = useMemo(() => flattenSettings(grouped), [grouped])
    const ctx = useMemo<Ctx>(() => ({ values, status }), [values, status])
    const loaded = !!grouped
    const [dirty, setDirty] = useState<ReadonlySet<string>>(() => new Set())
    const [drafts, setDrafts] = useState<Record<string, Draft>>({})
    const setDraft = useCallback((id: string, fn: (d: Draft | undefined) => Draft | undefined) => {
        setDrafts(prev => {
            const next = fn(prev[id])
            if (next === prev[id]) return prev
            const out = { ...prev }
            if (next) out[id] = next
            else delete out[id]
            return out
        })
    }, [])
    const unsaved = useUnsavedChanges(dirty.size > 0)
    const section: PageSection | undefined = param === "danger" || param === "alerts" ? param : sections.find(s => s.id === param)?.id
    // The section on screen: Easy and phones show a list until one is opened; wide screens open the first tab.
    const shownSection = easy || phone ? section : (section ?? sections[0].id)

    const report = useCallback((id: string, isDirty: boolean) => {
        setDirty(prev => {
            if (prev.has(id) === isDirty) return prev
            const next = new Set(prev)
            if (isDirty) next.add(id)
            else next.delete(id)
            return next
        })
    }, [])

    const goto = useCallback((cardId: string) => {
        const card = cardById(cardId)
        if (card && card.section !== shownSection) {
            navigate(`/settings/${card.section}#${cardId}`)
            return
        }
        setTimeout(() => flashCard(cardId), 50)
    }, [shownSection, navigate])

    // /settings#<card> from ⌘K and other pages
    useEffect(() => {
        let id = ""
        try { id = decodeURIComponent(location.hash.slice(1)) } catch { /* a mangled link */ }
        const card = cardById(id)
        if (!loaded || !card || (easy && EASY_CARDS[id])) return
        if (card.section !== shownSection) {
            navigate(`/settings/${card.section}#${id}`, { replace: true })
            return
        }
        const t = setTimeout(() => flashCard(id), 80)
        return () => clearTimeout(t)
    }, [location.hash, loaded, easy, shownSection, navigate])

    if (isLoading) return <SettingsSkeleton />
    // a failed background refetch keeps the cached settings; only a page with none shows the error
    if (!grouped) {
        return (
            <div className="space-y-4">
                <h1 className="sr-only">{t("page.title")}</h1>
                <p className="text-sm text-muted-foreground">{t("page.loadFailed")}</p>
                <Button variant="outline" onClick={() => refetch()}>{t("page.tryAgain")}</Button>
            </div>
        )
    }

    const cardsOf = (id: SectionId) => id === "router" ? <RouterSettings /> : cardsIn(id).map(c => <CardView key={c.id} card={c} />)

    let body: ReactNode
    if (easy) {
        body = <EasySettings />
    } else if (phone && !section) {
        body = <SectionList sections={sections} ctx={ctx} dirty={dirty} onOpen={id => navigate(`/settings/${id}`)} />
    } else if (phone && section) {
        const meta = section === "danger" ? DANGER : section === "alerts" ? ALERTS : sections.find(s => s.id === section)!
        body = (
            <div className="space-y-4">
                <Button variant="ghost" size="sm" className="-ms-2 h-11 gap-1.5 px-2 text-muted-foreground" onClick={() => navigate("/settings")}>
                    <ArrowLeft className="size-4 rtl:rotate-180" />{t("page.title")}
                </Button>
                <div className="flex items-center gap-3">
                    <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", section === "danger" ? "bg-red-500/10 text-red-500" : "bg-muted text-muted-foreground")}>
                        <meta.icon className="size-[18px]" aria-hidden />
                    </span>
                    <div className="min-w-0">
                        <h2 className="text-lg font-semibold leading-6">{meta.title}</h2>
                        <p className="text-sm text-muted-foreground">{meta.description}</p>
                    </div>
                </div>
                <div className="@container space-y-2.5">{section === "danger" ? <DangerCards /> : section === "alerts" ? <AlertRulesCard /> : cardsOf(section)}</div>
            </div>
        )
    } else {
        // Wide screens: one tab per section on the left, its settings on the right, as on Logs.
        const active: PageSection = section ?? sections[0].id
        const tabs = [
            ...sections.flatMap(s => {
                const tab = { id: s.id as PageSection, title: s.title, icon: s.icon, note: sectionNote(s.id, ctx), dirty: cardsIn(s.id).some(c => dirty.has(c.id)) }
                return s.id === "telegram" ? [tab, { id: ALERTS.id as PageSection, title: ALERTS.title, icon: ALERTS.icon, note: undefined, dirty: false }] : [tab]
            }),
            { id: DANGER.id as PageSection, title: DANGER.title, icon: DANGER.icon, note: undefined, dirty: false },
        ]
        body = (
            <Tabs dir={i18n.dir()} orientation="vertical" value={active} onValueChange={id => navigate(`/settings/${id}`)}>
                <TabsList aria-label={t("nav.sections")}>
                    {tabs.map(tab => (
                        <TabsTrigger key={tab.id} value={tab.id} title={tab.note} className={cn(tab.id === "danger" && "text-destructive-text data-[state=active]:text-destructive-text")}>
                            <tab.icon />
                            <span className="flex-1 text-start">{tab.title}</span>
                            {tab.dirty
                                ? <span className="size-1.5 rounded-full bg-warning" role="img" aria-label={t("nav.unsaved")} />
                                : tab.note && <span className="size-1.5 rounded-full bg-warning/60" aria-hidden />}
                        </TabsTrigger>
                    ))}
                </TabsList>
                <TabsContent value={active} className="@container min-w-0">
                    <div className="space-y-4">
                        {active === "danger" ? <DangerCards /> : active === "alerts" ? <AlertRulesCard /> : cardsOf(active)}
                    </div>
                </TabsContent>
            </Tabs>
        )
    }

    return (
        <SettingsPageProvider value={{ ctx, goto, report, drafts, setDraft }}>
            <div className="space-y-5 animate-in fade-in duration-300">
                <SettingsHeader ctx={ctx} phone={phone} easy={easy} />
                {body}
            </div>
            <Dialog open={unsaved.showDialog} onOpenChange={o => { if (!o) unsaved.cancelNavigation() }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>{t("page.leaveTitle")}</DialogTitle>
                        <DialogDescription>{t("page.leaveText")}</DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button variant="outline" onClick={unsaved.cancelNavigation}>{t("page.keepEditing")}</Button>
                        <Button variant="destructive" onClick={unsaved.confirmNavigation}>{t("page.discard")}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </SettingsPageProvider>
    )
}

/** Phones: the sections as a list; each opens as its own page. */
function SectionList({ sections, ctx, dirty, onOpen }: { sections: SectionDef[]; ctx: Ctx; dirty: ReadonlySet<string>; onOpen: (id: PageSection) => void }) {
    const { t } = useTranslation("settings")
    const rows = [
        ...sections.flatMap(s => {
            const row = { ...s, note: sectionNote(s.id, ctx) }
            return s.id === "telegram" ? [row, { ...ALERTS, note: undefined }] : [row]
        }),
        { ...DANGER, note: undefined },
    ]
    return (
        <nav aria-label={t("nav.sections")} className="overflow-hidden rounded-xl border border-border/60 bg-card">
            {rows.map((s, i) => {
                const danger = s.id === "danger"
                const unsaved = !danger && s.id !== "alerts" && cardsIn(s.id as SectionId).some(c => dirty.has(c.id))
                return (
                    <button
                        key={s.id} type="button" onClick={() => onOpen(s.id)}
                        className={cn("flex w-full items-center gap-3 px-3.5 py-3 text-start transition-colors active:bg-muted/60", i > 0 && "border-t border-border/40")}
                    >
                        <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg",
                            danger ? "bg-red-500/10 text-red-500" : s.note ? "bg-amber-500/10 text-amber-500" : "bg-muted text-muted-foreground")}>
                            <s.icon className="size-[18px]" aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                            <span className={cn("block text-[15px] font-medium", danger && "text-red-500")}>{s.title}</span>
                            <span className={cn("block text-[13px] leading-[17px]", s.note ? "text-amber-600 dark:text-amber-500" : "text-muted-foreground")}>{s.note ?? s.description}</span>
                        </span>
                        {unsaved && <span className="flex items-center gap-1.5 text-xs text-amber-500"><span className="size-1.5 rounded-full bg-amber-500" />{t("nav.unsaved")}</span>}
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
                    </button>
                )
            })}
        </nav>
    )
}

function SettingsSkeleton() {
    return (
        <div className="space-y-5">
            <div className="space-y-2">
                <Skeleton className="h-8 w-40" />
                <Skeleton className="h-4 w-64" />
            </div>
            <Skeleton className="h-10 max-w-md" />
            <div className="max-w-[720px] space-y-2.5">
                {[0, 1, 2].map(i => (
                    <div key={i} className="overflow-hidden rounded-xl border border-border/60">
                        <Skeleton className="h-12 rounded-none" />
                        <div className="space-y-3 p-4">
                            <Skeleton className="h-4 w-3/4" />
                            <Skeleton className="h-4 w-1/2" />
                        </div>
                    </div>
                ))}
            </div>
        </div>
    )
}
