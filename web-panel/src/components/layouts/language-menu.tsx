import { useTranslation } from "react-i18next"
import { LanguageSwitcher, ToggleGroup, ToggleGroupItem } from "@nasnet-community/ui"
import { LANGUAGES, getLanguageInfo, setLanguage, type LanguageCode } from "@/i18n"

const OPTIONS = LANGUAGES.map((l) => ({ value: l.code, label: l.nativeName, flag: l.flag }))

/** Flag button with English and فارسی, as in nasnet-panel's header. */
export function LanguageMenu({ className }: { className?: string }) {
    const { t, i18n } = useTranslation("layout")
    return (
        <LanguageSwitcher
            options={OPTIONS}
            value={getLanguageInfo(i18n.resolvedLanguage).code}
            onValueChange={(v) => setLanguage(v as LanguageCode)}
            label={t("language.label")}
            className={className}
        />
    )
}

/** Both languages side by side, for the phone menu. */
export function LanguagePicker() {
    const { t, i18n } = useTranslation("layout")
    return (
        <ToggleGroup
            dir={i18n.dir()}
            type="single"
            value={getLanguageInfo(i18n.resolvedLanguage).code}
            // Pressing the chosen one again gives "", which isn't a language.
            onValueChange={(next) => next && setLanguage(next as LanguageCode)}
            aria-label={t("language.label")}
            className="grid w-full grid-cols-2 rounded-lg bg-transparent p-[3px]"
        >
            {LANGUAGES.map((l) => (
                <ToggleGroupItem
                    key={l.code}
                    value={l.code}
                    lang={l.code}
                    // font-sans again, or فارسی keeps the font of an English page
                    className="h-11 gap-2 rounded-md font-sans data-[state=on]:bg-accent data-[state=on]:font-semibold data-[state=on]:shadow-none"
                >
                    <img src={l.flag} alt="" className="h-4 w-5.5 shrink-0 rounded-[2px] object-cover" />
                    {l.nativeName}
                </ToggleGroupItem>
            ))}
        </ToggleGroup>
    )
}
