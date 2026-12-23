import { z } from "zod"
import type { TOptions } from "i18next"
import i18n from "@/i18n"

const msg = (key: string, vars?: TOptions) => i18n.t(`lib:validation.${key}`, vars ?? {}) as string
const err = (key: string) => ({ error: () => msg(key) })

const ipRegex = /^(\d{1,3}\.){3}\d{1,3}$|^([a-fA-F0-9:]+)$|^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*$/

export const nodeSchema = z.object({
    name: z.string().min(1, err("nameRequired")).max(100, err("nameTooLong")),
    ip: z
        .string()
        .min(1, err("ipRequired"))
        .regex(ipRegex, err("ipInvalid")),
    api_port: z.string().optional().default(""),
    agent_port: z.string().min(1, err("agentPortRequired")).default("9090"),
    country: z.string().optional().default(""),
    datacenter: z.string().optional().default(""),
    is_stealth: z.boolean().optional().default(false),
    is_persistent_stealth: z.boolean().optional().default(false),
})

export type NodeFormData = z.infer<typeof nodeSchema>
