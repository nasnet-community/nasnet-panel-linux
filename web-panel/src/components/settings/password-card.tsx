import { useState } from "react"
import { Loader2 } from "lucide-react"
import { Trans, useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useChangePassword } from "@/lib/queries/use-settings"
import { SettingRow, SettingsGroup, Value } from "@/components/settings-page/settings-group"
import type { CardDef } from "./catalog"
import { usePage } from "./settings-card"

/** The admin login: the username is set in .env, the password changes here. */
export function PasswordCard({ card }: { card: CardDef }) {
    const { ctx } = usePage()
    const { t } = useTranslation("settings")
    const [open, setOpen] = useState(false)
    return (
        <SettingsGroup id={card.id} icon={card.icon} title={card.title} description={card.description}>
            <SettingRow
                label={t("password.username")}
                action={<span title={t("card.envTitle", { name: "ADMIN_USERNAME" })} className="rounded border border-border px-1.5 py-px font-mono text-[11px] text-muted-foreground">.env</span>}
            >
                <Value mono>{ctx.status?.admin.username}</Value>
            </SettingRow>
            <SettingRow
                label={t("password.password")}
                action={<Button type="button" variant="outline" size="sm" className="h-8" onClick={() => setOpen(true)}>{t("password.change")}</Button>}
            >
                <span className="font-mono text-[13px] text-muted-foreground">••••••••••</span>
            </SettingRow>
            <ChangePasswordDialog open={open} onOpenChange={setOpen} username={ctx.status?.admin.username} />
        </SettingsGroup>
    )
}

export function ChangePasswordDialog({ open, onOpenChange, username }: { open: boolean; onOpenChange: (o: boolean) => void; username?: string }) {
    const { t } = useTranslation("settings")
    const change = useChangePassword()
    const [current, setCurrent] = useState("")
    const [next, setNext] = useState("")
    const [again, setAgain] = useState("")
    const [tried, setTried] = useState(false)
    const errors = {
        current: !current ? t("card.required") : "",
        next: next.length < 8 ? t("password.min", { count: 8 }) : "",
        again: again !== next ? t("password.mismatch") : "",
    }
    const close = (o: boolean) => {
        onOpenChange(o)
        if (!o) { setCurrent(""); setNext(""); setAgain(""); setTried(false) }
    }
    const submit = async (e: React.FormEvent) => {
        e.preventDefault()
        setTried(true)
        if (errors.current || errors.next || errors.again) return
        try {
            await change.mutateAsync({ current_password: current, new_password: next, confirm_password: again })
            close(false)
        } catch { /* the mutation toasts */ }
    }
    const field = (id: string, label: string, value: string, set: (v: string) => void, error: string, auto: string) => (
        <div className="space-y-1.5">
            <Label htmlFor={id}>{label}</Label>
            <Input id={id} type="password" autoComplete={auto} value={value} onChange={e => set(e.target.value)} aria-invalid={tried && !!error} />
            {tried && error && <p className="text-xs text-red-500">{error}</p>}
        </div>
    )
    return (
        <Dialog open={open} onOpenChange={close}>
            <DialogContent className="sm:max-w-md">
                <form onSubmit={submit} className="space-y-4">
                    <DialogHeader>
                        <DialogTitle>{t("password.dialogTitle")}</DialogTitle>
                        <DialogDescription>
                            {username
                                ? <Trans t={t} i18nKey="password.forUser" values={{ username }} components={{ name: <span dir="ltr" className="font-mono text-foreground" /> }} />
                                : t("password.forAdmin")}
                        </DialogDescription>
                    </DialogHeader>
                    {field("pw-current", t("password.current"), current, setCurrent, errors.current, "current-password")}
                    {field("pw-new", t("password.new"), next, setNext, errors.next, "new-password")}
                    {field("pw-again", t("password.again"), again, setAgain, errors.again, "new-password")}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={() => close(false)}>{t("password.cancel")}</Button>
                        <Button type="submit" disabled={change.isPending}>{change.isPending && <Loader2 className="me-1.5 size-4 animate-spin" />}{t("password.submit")}</Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
