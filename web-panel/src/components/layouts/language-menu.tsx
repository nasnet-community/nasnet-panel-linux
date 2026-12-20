import { useTranslation } from "react-i18next"
import { LanguageSwitcher } from "@nasnet-community/ui"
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
