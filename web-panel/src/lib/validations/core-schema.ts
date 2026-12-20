import { z } from "zod"
import type { TOptions } from "i18next"
import i18n from "@/i18n"
import type { CoreProtocol } from "@/lib/types/cores"

const msg = (key: string, vars?: TOptions) => i18n.t(`lib:validation.${key}`, vars ?? {}) as string
const err = (key: string) => ({ error: () => msg(key) })

const coreProtocolEnum = z.enum(["ssh", "mtproto"])

/** protocol → the RHF settings-slot key. */
export const SETTINGS_SLOT: Record<CoreProtocol, string> = {
    ssh: "ssh_settings",
    mtproto: "mtproto_settings",
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

export const coreFormSchema = z
    .object({
        node_id: z.number().int().positive(),
        protocol: coreProtocolEnum,
        listen: z.string().optional(),
        port: z.number(err("portRange")).int().min(1, err("portRange")).max(65535, err("portRange")),
        egress_mode: z.enum(["direct", "xray"]).optional(),
        remark: z.string().max(100, err("remarkTooLong")).optional(),
        is_disabled: z.boolean().optional(),
        ssh_settings: z.any().optional(),
        mtproto_settings: z.any().optional(),
    })
    .superRefine((data, ctx) => {
        const proto = data.protocol as CoreProtocol
        const slot = SETTINGS_SLOT[proto]
        const s = ((data as Record<string, unknown>)[slot] ?? {}) as Record<string, unknown>

        const str = (k: string) => (typeof s[k] === "string" ? (s[k] as string) : "")

        switch (proto) {
            case "ssh":
                if (data.port === 22) {
                    ctx.addIssue({
                        code: "custom",
                        message: msg("sshPort22"),
                        path: ["port"],
                    })
                }
                break

            case "mtproto": {
                // telemt's middle-proxy sockets would go around Xray.
                if (data.egress_mode === "xray" && (s.middle_proxy === true || str("adtag_default") !== "")) {
                    ctx.addIssue({
                        code: "custom",
                        message: msg("mtprotoXrayEgress"),
                        path: ["egress_mode"],
                    })
                }
                // An ad tag only reaches Telegram through the middle proxy; without
                // it the relay ignores the setting entirely.
                if (str("adtag_default") !== "" && s.middle_proxy !== true) {
                    ctx.addIssue({
                        code: "custom",
                        message: msg("mtprotoAdTag"),
                        path: [slot, "adtag_default"],
                    })
                }

                // An absent `modes` key means "offer all" (the hub applies the
                // same default), so only an explicit all-off object is an error.
                const modesGiven = s.modes != null
                const modes = (
                    modesGiven ? s.modes : { classic: true, secure: true, tls: true }
                ) as Record<string, boolean | undefined>
                const anyMode = !!(modes.classic || modes.secure || modes.tls)
                if (modesGiven && !anyMode) {
                    ctx.addIssue({
                        code: "custom",
                        message: msg("mtprotoModes"),
                        path: [slot, "modes"],
                    })
                }
                // FakeTLS encodes the SNI into the client secret, so with no domain
                // the mode cannot be offered at all.
                const hasDomain =
                    str("tls_domain") !== "" ||
                    (Array.isArray(s.tls_domains_extra) &&
                        (s.tls_domains_extra as unknown[]).some(
                            (d) => typeof d === "string" && d.trim() !== "",
                        ))
                if (modesGiven && modes.tls && !hasDomain) {
                    ctx.addIssue({
                        code: "custom",
                        message:
                            !modes.classic && !modes.secure
                                ? msg("fakeTlsOnlyNoDomain")
                                : msg("fakeTlsNoDomain"),
                        path: [slot, "tls_domain"],
                    })
                }
                // A pinned link mode the relay does not offer produces links that
                // cannot connect.
                const lm = str("link_mode")
                if (lm && lm !== "auto" && !modes[lm]) {
                    ctx.addIssue({
                        code: "custom",
                        message: msg("linkModeDisabled", { mode: lm }),
                        path: [slot, "link_mode"],
                    })
                }
                break
            }

        }
    })

export type CoreFormData = z.infer<typeof coreFormSchema>
