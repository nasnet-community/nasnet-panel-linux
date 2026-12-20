import { z } from "zod"
import type { TOptions } from "i18next"
import i18n from "@/i18n"

const msg = (key: string, vars?: TOptions) => i18n.t(`lib:validation.${key}`, vars ?? {}) as string
const err = (key: string) => ({ error: () => msg(key) })

export const nodeGeneralSchema = z.object({
    name: z.string().trim().min(1, err("nameRequired")).max(255, err("max255")),
    ip: z.union([z.ipv4(), z.ipv6()], err("ipv4or6")),
    country_code: z
        .string()
        .regex(/^(?:[A-Za-z]{2}|-)?$/, err("countryCode"))
        .optional()
        .or(z.literal("")),
    datacenter: z.string().max(255).optional().or(z.literal("")),
    is_active: z.boolean(),
})

export type NodeGeneralFormData = z.infer<typeof nodeGeneralSchema>

export const nodeAgentSchema = z.object({
    agent_port: z
        .number()
        .int()
        .min(1, err("portBetween"))
        .max(65535, err("portBetween")),
    api_port: z
        .number()
        .int()
        .min(1, err("portBetween"))
        .max(65535, err("portBetween")),
    is_stealth: z.boolean(),
    is_persistent_stealth: z.boolean(),
})

export type NodeAgentFormData = z.infer<typeof nodeAgentSchema>

export const nodeXrayLogSchema = z.object({
    loglevel: z.enum(["debug", "info", "warning", "error", "none"]),
    access: z.string().optional().or(z.literal("")),
    error: z.string().optional().or(z.literal("")),
    dnsLog: z.boolean(),
})

export type NodeXrayLogFormData = z.infer<typeof nodeXrayLogSchema>

export const nodeBandwidthSchema = z.object({
    bandwidth_enabled: z.boolean(),
    bandwidth_interface: z.string().min(1, err("interfaceRequired")).optional().or(z.literal("")),
    bandwidth_total_bw: z.number().int(),
})

export type NodeBandwidthFormData = z.infer<typeof nodeBandwidthSchema>

export const nodeStarlinkSchema = z.object({
    starlink_enabled: z.boolean(),
    starlink_dish_address: z.string().optional().or(z.literal("")),
})

export type NodeStarlinkFormData = z.infer<typeof nodeStarlinkSchema>

export const nodeSSHSchema = z.object({
    ssh_enabled: z.boolean(),
    ssh_port: z
        .number()
        .int()
        .min(1, err("portBetween"))
        .max(65535, err("portBetween")),
})

export type NodeSSHFormData = z.infer<typeof nodeSSHSchema>

// Unified schema combining all sections
export const nodeSettingsSchema = nodeGeneralSchema
    .merge(nodeAgentSchema)
    .merge(nodeXrayLogSchema.omit({ access: true, error: true }).extend({
        log_access: z.string().optional().or(z.literal("")),
        log_error: z.string().optional().or(z.literal("")),
        enable_access_log: z.boolean(),
    }))
    .merge(nodeBandwidthSchema)
    .merge(nodeStarlinkSchema)
    .merge(nodeSSHSchema)
    .extend({
        maintenance_mode: z.boolean(),
        maintenance_message: z.string().max(2000, err("max2000")),
    })
    .superRefine((values, ctx) => {
        const issue = (field: string, message: string) => ctx.addIssue({ code: "custom", path: [field], message })
        if (values.starlink_enabled) {
            const address = values.starlink_dish_address || ""
            const match = address.match(/^(?:\[([a-fA-F0-9:]+)\]|([a-zA-Z0-9.-]+)):(\d+)$/)
            if (!match || Number(match[3]) < 1 || Number(match[3]) > 65535) {
                issue("starlink_dish_address", msg("dishAddress"))
            }
        }
    })

export type NodeSettingsFormData = z.infer<typeof nodeSettingsSchema>
