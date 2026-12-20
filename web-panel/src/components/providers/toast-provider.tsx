import type { CSSProperties } from "react"
import { Toaster } from "sonner"
import { useTranslation } from "react-i18next"

// Toasts are rendered by @/lib/toast (ToastCard on sonner.custom); the card
// surface and layout overrides live in globals.css.
export function ToastProvider() {
    const { t } = useTranslation("common")
    return (
        <Toaster
            position="bottom-right"
            dir="auto"
            visibleToasts={3}
            gap={8}
            offset={{ bottom: 16, right: 16 }}
            mobileOffset={{ bottom: "calc(env(safe-area-inset-bottom) + 12px)", left: 16, right: 16 }}
            swipeDirections={["top", "left", "right"]}
            containerAriaLabel={t("toast.region")}
            toastOptions={{ unstyled: true }}
            style={{ "--width": "380px" } as CSSProperties}
        />
    )
}
