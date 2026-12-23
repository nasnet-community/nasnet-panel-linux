import { Moon, Sun } from "lucide-react"
import { useTranslation } from "react-i18next"
import { Switch, cn } from "@nasnet-community/ui"
import { useTheme } from "@/components/providers/theme-provider"

const label = "inline-flex cursor-pointer items-center gap-1 rounded-sm px-1.5 py-0.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary [&_svg]:size-3.5"

function useIsLight() {
    const { theme, resolvedTheme, setTheme } = useTheme()
    const isLight = theme === "light" || (theme === "system" && resolvedTheme === "light")
    return { isLight, setTheme }
}

/** Dark ◯ Light row, as in nasnet-panel's account menu. */
export function ThemeSwitch({ className }: { className?: string }) {
    const { t } = useTranslation("layout")
    const { isLight, setTheme } = useIsLight()
    return (
        <div className={cn("flex items-center justify-center gap-2 px-3 py-2", className)}>
            <button type="button" className={cn(label, !isLight && "font-semibold text-foreground")} onClick={() => setTheme("dark")}>
                <Moon aria-hidden />{t("theme.dark")}
            </button>
            <Switch checked={isLight} onCheckedChange={(on) => setTheme(on ? "light" : "dark")} aria-label={t("theme.switchLabel")}/>
            <button type="button" className={cn(label, isLight && "font-semibold text-foreground")} onClick={() => setTheme("light")}>
                <Sun aria-hidden />{t("theme.light")}
            </button>
        </div>
    )
}

/** One switch with its label in front, for the phone menu. */
export function ThemeRow() {
    const { t } = useTranslation("layout")
    const { isLight, setTheme } = useIsLight()
    return (
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-base font-medium">
            {t("theme.switchLabel")}
            <Switch checked={isLight} onCheckedChange={(on) => setTheme(on ? "light" : "dark")} aria-label={t("theme.switchLabel")} />
        </label>
    )
}

/** One sun button that turns the light on and off, as on nasnet-panel's start page. */
export function ThemeLightButton() {
    const { t } = useTranslation("layout")
    const { isLight, setTheme } = useIsLight()
    return (
        <button
            type="button"
            aria-label={isLight ? t("theme.lightOn") : t("theme.lightOff")}
            aria-pressed={isLight}
            title={isLight ? t("theme.switchToDark") : t("theme.switchToLight")}
            onClick={() => setTheme(isLight ? "dark" : "light")}
            className={cn(
                "relative inline-flex size-9 cursor-pointer items-center justify-center rounded-md text-foreground transition-colors hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                !isLight && "text-muted-foreground after:pointer-events-none after:absolute after:top-1/2 after:left-1/2 after:h-[1.5px] after:w-[22px] after:-translate-1/2 after:-rotate-45 after:bg-current after:content-['']",
            )}
        >
            <Sun className="size-4" aria-hidden />
        </button>
    )
}
