import { z } from "zod"
import type { TOptions } from "i18next"
import i18n from "@/i18n"

const msg = (key: string, vars?: TOptions) => i18n.t(`lib:validation.${key}`, vars ?? {}) as string
const err = (key: string) => ({ error: () => msg(key) })

export const reverseProxySchema = z.object({
    type: z.enum(["bridge", "portal"]),
    tag: z.string().min(1, err("tagRequired")).max(100),
    domain: z.string().max(200),
    interconnection_tag: z.string(),
    outbound_tag: z.string(),
    interconnection_tags: z.array(z.string()),
    inbound_tags: z.array(z.string()),
}).superRefine((data, ctx) => {
    if (data.type === "bridge") {
        if (!data.interconnection_tag) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: msg("bridgeInterconnection"),
                path: ["interconnection_tag"],
            })
        }
        if (!data.outbound_tag) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: msg("bridgeOutbound"),
                path: ["outbound_tag"],
            })
        }
    } else {
        if (!data.interconnection_tags || data.interconnection_tags.length === 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: msg("portalInterconnection"),
                path: ["interconnection_tags"],
            })
        }
        if (!data.inbound_tags || data.inbound_tags.length === 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: msg("portalInbound"),
                path: ["inbound_tags"],
            })
        }
    }
})

export type ReverseProxyFormData = z.infer<typeof reverseProxySchema>
