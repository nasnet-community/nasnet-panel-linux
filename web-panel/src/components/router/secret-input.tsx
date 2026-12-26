import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Eye, EyeOff } from "lucide-react"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

/** A password that can be looked at. */
export function SecretInput({ className, open = false, ...props }: React.ComponentProps<typeof Input> & { open?: boolean }) {
    const { t } = useTranslation("router")
    const [seen, setSeen] = useState(open)
    const Icon = seen ? EyeOff : Eye
    return (
        <div className="relative" dir="ltr">
            <Input {...props} type={seen ? "text" : "password"} autoComplete="off" spellCheck={false} className={cn("h-11 pe-11", seen && "font-mono", className)} />
            <button
                type="button"
                aria-label={t(seen ? "wifi.hidePassword" : "wifi.showPassword")}
                aria-pressed={seen}
                onClick={() => setSeen(!seen)}
                className="absolute inset-y-0 end-0 grid w-11 place-items-center rounded-md text-text-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
                <Icon aria-hidden className="size-4" />
            </button>
        </div>
    )
}
