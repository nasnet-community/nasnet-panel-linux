import { useState, useEffect } from "react"
import { useNavigate, useSearchParams } from "react-router"
import { useForm, Controller } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { Alert, Button, Card, Checkbox, Field, Input, Label, PasswordInput } from "@nasnet-community/ui"
import { useTranslation } from "react-i18next"
import { ThemeLightButton } from "@/components/layouts/theme-switch"
import { LanguageMenu } from "@/components/layouts/language-menu"
import type { AfterLogin } from "@/components/guards/setup-gate"
import { toast } from "@/lib/toast"
import logo from "@/assets/nasnet-logo.png"

import { loginSchema, type LoginFormData } from "@/lib/validations/login-schema"
import { useAuthStore } from "@/store/auth-store"
import { ApiError } from "@/lib/api"

export default function LoginForm() {
    const navigate = useNavigate()
    const { t } = useTranslation("login")
    const [searchParams] = useSearchParams()
    const callbackUrl = searchParams.get("callbackUrl") || "/dashboard"

    const [isLoading, setIsLoading] = useState(false)
    const [formError, setFormError] = useState<string | null>(null)
    const [lockoutSeconds, setLockoutSeconds] = useState(0)

    const login = useAuthStore((state) => state.login)

    const {
        register,
        control,
        handleSubmit,
        formState: { errors },
    } = useForm<LoginFormData>({
        resolver: zodResolver(loginSchema),
        defaultValues: { username: "", password: "", rememberMe: false },
    })

    // Count down a rate-limit lockout.
    useEffect(() => {
        if (lockoutSeconds <= 0) return
        const timer = setInterval(() => {
            setLockoutSeconds((prev) => {
                if (prev <= 1) {
                    setFormError(null)
                    return 0
                }
                return prev - 1
            })
        }, 1000)
        return () => clearInterval(timer)
    }, [lockoutSeconds])

    const isLocked = lockoutSeconds > 0
    const disabled = isLoading || isLocked

    async function onSubmit(data: LoginFormData) {
        setFormError(null)
        setIsLoading(true)

        try {
            const success = await login(data.username, data.password, data.rememberMe)
            if (success) {
                toast.success(t("welcome"))
                navigate(callbackUrl, { state: { afterLogin: true } satisfies AfterLogin })
            } else {
                setFormError(t("errors.invalid"))
            }
        } catch (error) {
            if (error instanceof ApiError && error.status === 429) {
                // The message reads like "too many attempts, try again in 300 seconds".
                const match = error.message.match(/(\d+)\s*seconds?/)
                const seconds = match ? parseInt(match[1], 10) : 300
                setLockoutSeconds(seconds)
                setFormError(t("errors.tooMany"))
            } else {
                const message = error instanceof Error ? error.message : t("errors.failed")
                if (message.toLowerCase().includes("invalid") || message.toLowerCase().includes("credential")) {
                    setFormError(message)
                } else {
                    toast.error(message)
                }
            }
        } finally {
            setIsLoading(false)
        }
    }

    return (
        <main className="relative flex min-h-dvh items-center justify-center bg-background p-4">
            <div className="absolute end-4 top-4 flex items-center gap-2 [&_button]:relative [&_button]:tap">
                <LanguageMenu />
                <ThemeLightButton />
            </div>

            <div className="w-full max-w-sm">
                <div className="mb-6 flex flex-col items-center gap-3 text-center">
                    <img src={logo} alt="" className="size-12 rounded-full object-cover" />
                    <h1 className="text-xl font-semibold">{t("layout:brand")}</h1>
                </div>

                <Card className="p-6">
                    <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col gap-4" noValidate>
                        <Field label={t("username")} htmlFor="username" error={errors.username?.message && t(errors.username.message)}>
                            <Input
                                id="username"
                                autoComplete="username"
                                autoFocus
                                disabled={disabled}
                                aria-invalid={!!errors.username}
                                {...register("username")}
                            />
                        </Field>

                        <Field label={t("password")} htmlFor="password" error={errors.password?.message && t(errors.password.message)}>
                            <PasswordInput
                                id="password"
                                autoComplete="current-password"
                                disabled={disabled}
                                aria-invalid={!!errors.password}
                                {...register("password")}
                            />
                        </Field>

                        <div className="flex items-center gap-2">
                            <Controller
                                control={control}
                                name="rememberMe"
                                render={({ field }) => (
                                    <Checkbox
                                        id="rememberMe"
                                        checked={field.value}
                                        onCheckedChange={(v) => field.onChange(v === true)}
                                        disabled={disabled}
                                    />
                                )}
                            />
                            <Label htmlFor="rememberMe" className="font-normal">
                                {t("rememberMe")}
                            </Label>
                        </div>

                        {formError && (
                            <Alert variant="destructive" role="alert">
                                {formError}
                                {isLocked && <span className="ms-1 tabular-nums">{t("tryAgainIn", { seconds: lockoutSeconds })}</span>}
                            </Alert>
                        )}

                        <Button type="submit" className="w-full" loading={isLoading} disabled={disabled}>
                            {isLocked ? t("locked", { seconds: lockoutSeconds }) : t("signIn")}
                        </Button>
                    </form>
                </Card>
            </div>
        </main>
    )
}
