import { faIR } from "date-fns/locale"
import i18n from "."

/** True while the panel is in Farsi. */
export function isFarsi(): boolean {
    return i18n.resolvedLanguage === "fa"
}

/** date-fns locale for the current language: pass as `{ locale: dateLocale() }`. */
export function dateLocale() {
    return isFarsi() ? faIR : undefined
}

/** Intl locale for numbers and dates; Farsi keeps Latin digits, like the rest of its text. */
export function intlLocale(): string {
    return isFarsi() ? "fa-IR-u-nu-latn" : "en-US"
}
