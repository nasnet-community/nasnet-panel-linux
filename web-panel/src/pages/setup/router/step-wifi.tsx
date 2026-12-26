import { useId, useState } from "react"
import { Eye, EyeOff } from "lucide-react"
import { Button } from "@nasnet-community/ui"
import { Reveal, Swap } from "@/components/motion"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { useIsMobile } from "@/hooks/use-is-mobile"
import { ErrorText, FieldWithButton, InsideButton, TextButton } from "./parts"
import { wifiNamesOf } from "./answers"
import { wordIn } from "./model"
import { betterName, newName, newPassword, nameTooLong, refusedWord } from "./rules"
import { Screen, WHY_ID } from "./shell"
import { useWizard } from "./wizard-context"
import { useWords } from "./words"

export function StepWifi() {
    const { answers, secrets, update, setSecret, model: m, next, back } = useWizard()
    const { t } = useWords()
    const phone = useIsMobile()
    const id = useId()
    const [hidden, setHidden] = useState(false)
    const { ssid } = answers.wifi
    // The last name that was fine, to go back to when a new one isn't.
    const [good, setGood] = useState(() => (ssid && !refusedWord(ssid, m.wifiNames) ? ssid.trim() : ""))
    const [first] = useState(newPassword)
    const [spare] = useState(newName)

    const setName = (name: string) => update((a) => ({ wifi: { ...a.wifi, ssid: name, ssid5g: "", off: false } }))
    // Offered, not stored, until this page is left with Next.
    const offered = !secrets.psk && !answers.wifi.known && !answers.typed.psk
    const password = offered ? first : secrets.psk
    const [touched, setTouched] = useState(false)
    const shown = offered && touched ? "" : password

    const names = m.wifi?.names ?? [ssid]
    const word = wordIn(names, m.wifiNames)
    const long = names.some(nameTooLong)
    // a name can be fine alone and refused with the ending of a band
    const fine = (name: string) => !!name && !wordIn(wifiNamesOf({ ...answers.wifi, ssid: name, ssid5g: "" }), m.wifiNames)
    const instead = word ? [good, betterName(ssid)].find(fine) ?? spare : ""
    const nameError = word ? t(word.line ? "wifi.refusedLine" : "wifi.refused", { word: word.typed }) : long ? t("wifi.tooLong") : ""
    const missing = answers.typed.psk && !secrets.psk
    const passwordWrong = m.wifiProblem === "short"

    const problem = offered && !touched && (m.wifiProblem === "password") ? null : m.wifiProblem
    const split = names.length > 1
    const why = problem ? t(`why.wifi.${problem}`) : undefined

    return (
        <Screen
            id="wifi" title={t("wifi.title")} lead={phone ? t("wifi.leadShort") : t("wifi.lead")}
            back={<Button variant="outline" onClick={back}>{t("back")}</Button>} why={why}
            next={<Button type="submit" disabled={!!problem} aria-describedby={WHY_ID}>{t("next")}</Button>}
            onSubmit={() => {
                if (problem) return
                if (offered) setSecret("psk", first)
                update((a) => ({ wifi: { ...a.wifi, ssid: ssid.trim(), off: false } }))
                next()
            }}
            view={{ stage: "wifi", current: m.steps.indexOf("wifi"), refused: !!word }}
        >
            <div className="flex flex-col gap-[26px] max-md:gap-5">
                <div>
                    <div className="mb-2 flex items-baseline justify-between gap-3">
                        <label htmlFor={`${id}-name`} className="text-sm font-medium">{t("wifi.name")}</label>
                        <TextButton onClick={() => setName(newName())}>{t("wifi.anotherName")}</TextButton>
                    </div>
                    <Input
                        id={`${id}-name`} className="h-11" value={ssid} autoComplete="off" spellCheck={false} placeholder={t("wifi.nameExample")}
                        aria-invalid={!!nameError || undefined} aria-describedby={nameError ? `${id}-name-error` : undefined}
                        onChange={(e) => setName(e.target.value)} onBlur={() => { if (ssid.trim() && !word && !long) setGood(ssid.trim()) }}
                    />
                    <div aria-live="polite">
                        <Reveal open={!!nameError}>
                            <ErrorText id={`${id}-name-error`} className="pt-1.5">{nameError}</ErrorText>
                            {word && <Button variant="outline" size="sm" className="mt-4 max-md:h-11" onClick={() => setName(instead)}>{t("wifi.useInstead", { name: instead })}</Button>}
                        </Reveal>
                    </div>
                </div>
                <div>
                    <div className="mb-2 flex items-baseline justify-between gap-3">
                        <label htmlFor={`${id}-password`} className="text-sm font-medium">{t("wifi.password")}</label>
                        <TextButton onClick={() => { setHidden(false); setSecret("psk", newPassword()) }}>{t("wifi.generate")}</TextButton>
                    </div>
                    <FieldWithButton
                        id={`${id}-password`} type={hidden ? "password" : "text"} value={shown} autoComplete="new-password"
                        placeholder={answers.wifi.known ? "••••••••••" : undefined} aria-invalid={passwordWrong || missing || undefined} aria-describedby={`${id}-password-help`}
                        onChange={(e) => { setTouched(true); setSecret("psk", e.target.value) }}
                        button={<InsideButton label={t(hidden ? "wifi.show" : "wifi.hide")} onClick={() => setHidden(!hidden)}>{hidden ? <Eye /> : <EyeOff />}</InsideButton>}
                    />
                    <div id={`${id}-password-help`} className="mt-1.5" aria-live="polite">
                        <Swap as="div" fit on={missing ? "missing" : passwordWrong}>
                            {missing
                                ? <ErrorText>{t("wifi.typeAgain")}</ErrorText>
                                : passwordWrong
                                  ? <ErrorText>{t("wifi.passwordShort")}</ErrorText>
                                  : <p className="text-sm leading-[1.125rem] text-text-secondary">{answers.wifi.known && !secrets.psk ? t("wifi.passwordKept") : t("wifi.passwordHelp")}</p>}
                        </Swap>
                    </div>
                </div>
                {m.card?.can_both_bands && (
                    <div className="flex items-start gap-4 border-t border-border pt-[26px] max-md:pt-5">
                        <div className="flex-1">
                            <p id={`${id}-bands`} className="font-semibold">{t("wifi.split")}</p>
                            <div id={`${id}-bands-text`} className="text-sm text-text-secondary" aria-live="polite">
                                <Swap as="div" fit on={split}>
                                    {split && ssid.trim() ? t("wifi.splitNames", { a: names[0], b: names[1] }) : t("wifi.splitText")}
                                </Swap>
                            </div>
                        </div>
                        <Switch
                            aria-labelledby={`${id}-bands`} aria-describedby={`${id}-bands-text`}
                            checked={split} onCheckedChange={(on) => update((a) => ({ wifi: { ...a.wifi, both: a.wifi.both || on, split: on, ssid5g: "" } }))}
                        />
                    </div>
                )}
                {answers.again && !answers.wifi.known && (
                    <p><TextButton onClick={() => { update((a) => ({ wifi: { ...a.wifi, off: true } })); next() }}>{t("wifi.without")}</TextButton></p>
                )}
            </div>
        </Screen>
    )
}
