import { useId, useState } from "react"
import { Eye, EyeOff } from "lucide-react"
import { Textarea } from "@nasnet-community/ui"
import { Reveal, Swap } from "@/components/motion"
import { ErrorText, FieldWithButton, InsideButton, Segments } from "./parts"
import type { LoginDraft } from "./vps-draft"
import { useWords } from "./words"

/** Password or key of a VPS. Only ever in the memory of the page that shows it. */
export function LoginFields({ value, onChange, error }: { value: LoginDraft; onChange: (value: LoginDraft) => void; error?: string }) {
    const { t } = useWords()
    const id = useId()
    const [hidden, setHidden] = useState(true)
    const set = (change: Partial<LoginDraft>) => onChange({ ...value, ...change })
    const secret = (which: "password" | "phrase", label: string) => (
        <div>
            <label htmlFor={`${id}-${which}`} className="mb-2 block text-sm font-medium">{label}</label>
            <FieldWithButton
                id={`${id}-${which}`} type={hidden ? "password" : "text"} value={value[which]} autoComplete="new-password"
                onChange={(e) => set({ [which]: e.target.value })}
                aria-invalid={(which === "password" && !!error) || undefined} aria-describedby={which === "password" ? `${id}-error` : `${id}-phrase-help`}
                button={<InsideButton label={t(hidden ? "vpnServer.sign.show" : "vpnServer.sign.hide")} onClick={() => setHidden(!hidden)}>{hidden ? <Eye /> : <EyeOff />}</InsideButton>}
            />
        </div>
    )
    return (
        <>
            <Segments
                label={t("vpnServer.sign.how")} value={value.by} onChange={(by) => set({ by })} className="self-start"
                options={[{ value: "password", label: t("vpnServer.sign.password") }, { value: "key", label: t("vpnServer.sign.key") }]}
            />
            <div>
                <Swap as="div" fit on={value.by}>
                    {value.by === "password" ? secret("password", t("vpnServer.sign.password")) : (
                        <div className="flex flex-col gap-4">
                            <div>
                                <label htmlFor={`${id}-key`} className="mb-2 block text-sm font-medium">{t("vpnServer.sign.privateKey")}</label>
                                <Textarea
                                    id={`${id}-key`} dir="ltr" spellCheck={false} autoComplete="off" autoCapitalize="none" value={value.key} onChange={(e) => set({ key: e.target.value })}
                                    className="h-28 min-h-0 resize-none font-mono text-xs leading-[1.125rem]" aria-invalid={!!error || undefined} aria-describedby={`${id}-key-help ${id}-error`}
                                />
                                <p id={`${id}-key-help`} className="mt-1.5 text-sm leading-[1.125rem] text-text-secondary">{t("vpnServer.sign.keyHelp")}</p>
                            </div>
                            <div>
                                {secret("phrase", t("vpnServer.sign.phrase"))}
                                <p id={`${id}-phrase-help`} className="mt-1.5 text-sm leading-[1.125rem] text-text-secondary">{t("vpnServer.sign.phraseHelp")}</p>
                            </div>
                        </div>
                    )}
                </Swap>
                <Reveal open={!!error} role="alert" className="pt-2"><ErrorText id={`${id}-error`}>{error}</ErrorText></Reveal>
            </div>
        </>
    )
}
