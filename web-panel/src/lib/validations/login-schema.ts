import { z } from "zod"

// Messages are translation keys under login:.

export const loginSchema = z.object({
    username: z
        .string()
        .trim()
        .min(1, "errors.usernameRequired")
        .min(3, "errors.usernameShort"),
    password: z
        .string()
        .min(1, "errors.passwordRequired")
        .min(6, "errors.passwordShort"),
    rememberMe: z.boolean(),
})

export type LoginFormData = z.infer<typeof loginSchema>
