import { useState } from "react"
import { Trans, useTranslation } from "react-i18next"
import { CheckCircle2 } from "lucide-react"
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useCreateCoreUser } from "@/lib/queries"
import type { CoreProtocol, CoreUser } from "@/lib/types/cores"
import { CoreConfigCard } from "./core-config-card"

export function CreateCoreUserDialog({
    inboundId,
    nodeId,
    protocol,
    host,
    hostOnline,
    open,
    onOpenChange,
}: {
    inboundId: number
    nodeId: number
    protocol: CoreProtocol
    host?: string
    hostOnline: boolean
    open: boolean
    onOpenChange: (open: boolean) => void
}) {
    const { t } = useTranslation("cores")
    const create = useCreateCoreUser(inboundId, nodeId)
    const [email, setEmail] = useState("")
    const [username, setUsername] = useState("")
    const [secret, setSecret] = useState("")
    const [kLimit, setKLimit] = useState(1)
    const [created, setCreated] = useState<CoreUser | null>(null)

    const reset = () => {
        setEmail("")
        setUsername("")
        setSecret("")
        setKLimit(1)
        setCreated(null)
    }

    const handleOpenChange = (o: boolean) => {
        if (!o) reset()
        onOpenChange(o)
    }

    const submit = async () => {
        if (!email.trim()) return
        try {
            const res = await create.mutateAsync({
                email: email.trim(),
                username: username.trim() || undefined,
                secret: secret.trim() || undefined,
                k_limit: kLimit,
            })
            setCreated(res.user)
        } catch {
            // toast handled in the hook
        }
    }

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent className="max-w-md">
                {created ? (
                    <>
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                <CheckCircle2 className="size-5 text-emerald-500" />
                                {t("addUser.added")}
                            </DialogTitle>
                            <DialogDescription>
                                <Trans
                                    t={t}
                                    i18nKey="addUser.addedDescription"
                                    values={{ email: created.email }}
                                    components={{ b: <span className="font-medium" /> }}
                                />
                            </DialogDescription>
                        </DialogHeader>
                        {hostOnline ? (
                            <CoreConfigCard userId={created.id} host={host} protocol={protocol} />
                        ) : (
                            <p className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-600 dark:text-amber-400">
                                {t("addUser.offline")}
                            </p>
                        )}
                        <DialogFooter>
                            <Button variant="outline" onClick={reset}>
                                {t("addUser.another")}
                            </Button>
                            <Button onClick={() => handleOpenChange(false)}>{t("addUser.done")}</Button>
                        </DialogFooter>
                    </>
                ) : (
                    <>
                        <DialogHeader>
                            <DialogTitle>{t("users.add")}</DialogTitle>
                            <DialogDescription>
                                {t("addUser.description")}
                            </DialogDescription>
                        </DialogHeader>
                        <div className="space-y-4 py-2">
                            <div className="space-y-1.5">
                                <Label htmlFor="core-user-email">{t("addUser.email")}</Label>
                                <Input
                                    id="core-user-email"
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    placeholder="alice@example.com"
                                    autoFocus
                                />
                                <p className="text-xs text-muted-foreground">
                                    {t("addUser.emailHint")}
                                </p>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div className="space-y-1.5">
                                    <Label htmlFor="core-user-username">{t("addUser.username")}</Label>
                                    <Input
                                        id="core-user-username"
                                        value={username}
                                        onChange={(e) => setUsername(e.target.value)}
                                        placeholder={t("addUser.auto")}
                                    />
                                </div>
                                <div className="space-y-1.5">
                                    <Label htmlFor="core-user-klimit">{t("addUser.devices")}</Label>
                                    <Input
                                        id="core-user-klimit"
                                        type="number"
                                        min={1}
                                        value={kLimit}
                                        onChange={(e) => setKLimit(Math.max(1, Number(e.target.value) || 1))}
                                    />
                                </div>
                            </div>
                            <div className="space-y-1.5">
                                <Label htmlFor="core-user-secret">{t("addUser.secret")}</Label>
                                <Input
                                    id="core-user-secret"
                                    value={secret}
                                    onChange={(e) => setSecret(e.target.value)}
                                    placeholder={t("addUser.autoGenerated")}
                                />
                            </div>
                        </div>
                        <DialogFooter>
                            <Button variant="outline" onClick={() => handleOpenChange(false)}>
                                {t("addUser.cancel")}
                            </Button>
                            <Button onClick={submit} disabled={!email.trim() || create.isPending}>
                                {create.isPending ? t("addUser.adding") : t("users.add")}
                            </Button>
                        </DialogFooter>
                    </>
                )}
            </DialogContent>
        </Dialog>
    )
}
