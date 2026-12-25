import { useState, type ReactNode, type SyntheticEvent } from "react"
import { Link } from "react-router"
import { useTranslation } from "react-i18next"
import { LockKeyhole, Server } from "lucide-react"
import { Field, Segment, TEXT_ACTION } from "@/components/router/parts"
import { SecretInput } from "@/components/router/secret-input"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { SET_UP_VPN_SERVER } from "@/lib/home-vpn"
import { useRetryHomeVPN } from "@/lib/queries"
import type { HomeVPNRun } from "@/lib/types/home-vpn"
import { Mono } from "@/pages/setup/server/parts"
import { reasonOf, tell } from "./say"
import { Stages } from "./stages"
import { lineName, portOf } from "./story"
import { MAIN } from "./styles"
import type { TabData } from "./types"

type By = "password" | "key"

/** The panel forgot the login, as it should. The setup goes on with it. */
export function SignIn({ data: { view, askLogin }, run }: { data: TabData; run: HomeVPNRun }) {
    const { t } = useTranslation("homeVpn")
    const user = view.vps?.user || "root"
    const address = view.vps?.address || view.host
    return (
        <>
            <div className="grid grid-cols-[36px_minmax(0,1fr)_auto] items-center gap-3">
                <span className="flex size-9 items-center justify-center rounded-md bg-surface-3 text-text-secondary"><Server aria-hidden className="size-[18px]" /></span>
                <div className="min-w-0">
                    <p className="text-base leading-5 font-semibold">{t("way.vps")}</p>
                    <p className="text-sm text-text-secondary"><Mono>{address}</Mono>{t("comma")}{t("signIn.user")} <Mono>{user}</Mono></p>
                </div>
                <Link to={`${SET_UP_VPN_SERVER}&way=vps`} className={TEXT_ACTION}>{t("change")}</Link>
            </div>
            <LoginForm user={user} line={lineName(view)} onSignedIn={() => askLogin(false)}>
                <Stages waits run={run} port={portOf(view, run)} line={lineName(view)} title={t("title")} />
            </LoginForm>
        </>
    )
}

interface LoginFormProps {
    /** Empty for the one the router knows. */
    user: string
    line: string
    onSignedIn?: () => void
    /** Between the fields and the button. */
    children?: ReactNode
}

/** Goes on with the job. The login is only in here, and gone with the form. */
export function LoginForm({ user, line, onSignedIn, children }: LoginFormProps) {
    const { t } = useTranslation("homeVpn")
    const retry = useRetryHomeVPN()
    const [by, setBy] = useState<By>("password")
    const [password, setPassword] = useState("")
    const [key, setKey] = useState("")
    const [passphrase, setPassphrase] = useState("")
    const [error, setError] = useState<string>()

    const submit = async (e: SyntheticEvent) => {
        e.preventDefault()
        if (retry.isPending) return
        if (!(by === "password" ? password : key.trim())) return setError(t(by === "password" ? "signIn.noPassword" : "signIn.noKey"))
        const work = retry.mutateAsync(by === "password"
            ? { user, password, key: "", key_passphrase: "" }
            : { user, password: "", key, key_passphrase: passphrase })
        work.catch((refused: unknown) => setError(reasonOf(refused)))
        if (!(await tell(work, t("toast.goesOn")))) return
        setPassword("")
        setKey("")
        setPassphrase("")
        onSignedIn?.()
    }
    const typed = (set: (text: string) => void) => (e: { target: { value: string } }) => { set(e.target.value); setError(undefined) }

    return (
        <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-5">
            <div className="flex flex-col gap-3">
                <Segment
                    label={t("signIn.with")}
                    value={by}
                    options={[{ value: "password", label: t("signIn.password") }, { value: "key", label: t("signIn.key") }]}
                    onChange={(next) => { setBy(next); setError(undefined) }}
                />
                {by === "password" ? (
                    <Field label={t("signIn.password")} error={error}>
                        {(control) => <SecretInput {...control} value={password} onChange={typed(setPassword)} />}
                    </Field>
                ) : (
                    <>
                        <Field label={t("signIn.privateKey")} error={error}>
                            {(control) => <Textarea {...control} dir="ltr" rows={4} spellCheck={false} autoComplete="off" className="font-mono text-xs" value={key} onChange={typed(setKey)} />}
                        </Field>
                        <Field label={t("signIn.passphrase")} hint={t("signIn.passphraseHint")}>
                            {(control) => <SecretInput {...control} value={passphrase} onChange={typed(setPassphrase)} />}
                        </Field>
                    </>
                )}
                <p className="grid grid-cols-[16px_minmax(0,1fr)] gap-2.5 text-sm text-pretty text-text-secondary">
                    <LockKeyhole aria-hidden className="mt-0.5 size-4 text-muted-foreground" />
                    {t("signIn.once", { line })}
                </p>
            </div>
            {children}
            <div><Button type="submit" className={MAIN} loading={retry.isPending}>{t("signIn.go")}</Button></div>
        </form>
    )
}
