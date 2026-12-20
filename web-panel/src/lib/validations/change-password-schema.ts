import { z } from "zod"
import type { TOptions } from "i18next"
import i18n from "@/i18n"

const msg = (key: string, vars?: TOptions) => i18n.t(`lib:validation.${key}`, vars ?? {}) as string
const err = (key: string) => ({ error: () => msg(key) })

export const changePasswordSchema = z
    .object({
        current_password: z.string().min(1, err("currentPasswordRequired")),
        new_password: z
            .string()
            .min(8, err("newPasswordShort")),
        confirm_password: z.string().min(1, err("confirmPassword")),
    })
    .refine((data) => data.new_password === data.confirm_password, {
        message: msg("passwordsMismatch"),
        path: ["confirm_password"],
    })

export type ChangePasswordFormData = z.infer<typeof changePasswordSchema>
