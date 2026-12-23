import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { KeyRound, Upload } from "lucide-react"
import { Reveal, Swap } from "@/components/motion"
import { Button } from "@/components/ui/button"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { CopyableText } from "@/components/ui/copyable-text"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { useVpnText } from "@/components/network/use-vpn-text"
import { Notes } from "@/components/router/change-flow"
import { Field, Segment } from "@/components/router/parts"
import { SecretInput } from "@/components/router/secret-input"
import { useDeleteVPNProfile, useGenerateVPNKeypair, useSaveVPNProfile } from "@/lib/queries/use-network"
import { toast } from "@/lib/toast"
import { dayAtTime } from "@/lib/when"
import { isNasNet } from "@/lib/vpn-rows"
import type { NasNetVPN, VPNProfile, VPNProfileInput, WireGuardConfig } from "@/lib/types/network"
import type { PanelMode } from "@/lib/types/setup"

interface Props {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The VPN to change. Left out for a new one. */
    profile?: VPNProfile | null
    mode?: PanelMode
    nasnet?: NasNetVPN
    /** One that is on can't be changed, so the dialog offers to turn it off. */
    onTurnOff?: () => void
}

const EMPTY: WireGuardConfig = {
    private_key: "",
    address: "",
    dns: "",
    peer: { public_key: "", preshared_key: "", allowed_ips: ["0.0.0.0/0"], endpoint: "" },
}

/** A new VPN, or the settings of one. */
export function VpnAddDialog({ open, onOpenChange, ...rest }: Props) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {open && (
                <DialogContent className="max-w-[560px] overflow-y-auto">
                    <Form {...rest} onClose={() => onOpenChange(false)} />
                </DialogContent>
            )}
        </Dialog>
    )
}

type FormProps = Omit<Props, "open" | "onOpenChange"> & { onClose: () => void }

function Form({ profile, mode = "advanced", nasnet, onTurnOff, onClose }: FormProps) {
    const { t } = useTranslation("router")
    const save = useSaveVPNProfile()
    const remove = useDeleteVPNProfile()
    const confirm = useConfirm()
    const free = !!profile && isNasNet(profile)
    const broken = !!profile?.unreadable
    const on = !!profile?.enabled
    const [name, setName] = useState(profile?.name ?? "")
    const [config, setConfig] = useState<WireGuardConfig>(profile && !broken ? profile.config : EMPTY)
    const [by, setBy] = useState<"text" | "hand">("text")
    const [failed, setFailed] = useState("")
    const text = useVpnText({ onRead: (read) => read.suggested_name && setName((n) => n || read.suggested_name!) })
    const pasted = by === "text" && text.raw.trim() !== ""

    const submit = async () => {
        setFailed("")
        const called = name.trim()
        if (!called) return setFailed(t("vpn.dialog.noName"))
        if (!profile && by === "text" && !pasted) return setFailed(t("vpn.dialog.nothing"))
        if (by === "hand" && (!config.private_key.trim() || !config.peer.public_key.trim() || !config.peer.endpoint.trim() || !config.address.trim())) {
            return setFailed(t("vpn.dialog.missing"))
        }
        const input: VPNProfileInput = { name: called }
        if (pasted) input.raw = text.raw
        else if (!free) input.config = config
        try {
            await save.mutateAsync({ id: profile?.id, ...input })
            toast.success(t(profile ? "vpn.dialog.saved" : "vpn.dialog.added", { name: called }))
            onClose()
        } catch (error) {
            setFailed(error instanceof Error ? error.message : t("line.failed"))
        }
    }

    const del = async () => {
        if (!profile) return
        const sure = await confirm({
            title: t("vpn.dialog.deleteTitle", { name: profile.name }),
            description: t("vpn.dialog.deleteWhat"),
            confirmLabel: t("vpn.dialog.delete"),
            variant: "destructive",
        })
        if (!sure) return
        try {
            await remove.mutateAsync(profile.id)
            toast.success(t("vpn.dialog.deleted", { name: profile.name }))
            onClose()
        } catch (error) {
            toast.error(t("line.failed"), { description: error instanceof Error ? error.message : undefined })
        }
    }

    const servers = free ? nasnet?.servers ?? profile.servers ?? [] : []
    const server = nasnet?.server ?? profile?.server
    return (
        <form noValidate className="grid gap-5" onSubmit={(e) => { e.preventDefault(); void submit() }}>
            <DialogHeader className="border-0 pb-0 pe-8 text-start">
                <DialogTitle className="leading-6">{profile ? t("lines.changeName", { name: profile.name }) : t("vpn.add")}</DialogTitle>
                <DialogDescription className="text-text-secondary">
                    {t(broken ? "vpn.unreadable" : free ? "vpn.dialog.freeLead" : on ? "vpn.dialog.onLead" : profile ? "vpn.dialog.changeLead" : "vpn.dialog.addLead")}
                </DialogDescription>
            </DialogHeader>

            {!broken && (
                <fieldset disabled={on} className="grid gap-5 disabled:opacity-60">
                    <Field label={t("vpn.dialog.name")} hint={free && on ? t("vpn.dialog.nameOff") : undefined}>
                        {(c) => <Input {...c} className="h-11" autoComplete="off" maxLength={64} placeholder={profile ? undefined : t("vpn.dialog.nameExample")} value={name} onChange={(e) => setName(e.target.value)} />}
                    </Field>
                    {!free && mode === "advanced" && (
                        <Segment size="lg" label={t("vpn.dialog.how")} value={by} disabled={on} options={[{ value: "text", label: t("vpn.dialog.text") }, { value: "hand", label: t("vpn.dialog.hand") }]} onChange={setBy} />
                    )}
                    {!free && (
                        <Swap as="div" fit on={by}>
                            {by === "text" ? <Paste text={text} replaces={!!profile} /> : <ByHand config={config} onChange={setConfig} />}
                        </Swap>
                    )}
                </fieldset>
            )}

            {servers.length > 0 && (
                <div>
                    <p className="text-sm font-semibold">{t("vpn.dialog.servers")}</p>
                    <ul className="mt-1.5 divide-y divide-border-subtle border-y border-border-subtle text-sm">
                        {servers.map((s) => (
                            <li key={s} className="flex min-h-9 items-center justify-between gap-3">
                                <span className="truncate font-mono text-xs" dir="ltr">{s}</span>
                                {s === server && <span className="text-text-secondary">{t("vpn.dialog.usedNow")}</span>}
                            </li>
                        ))}
                    </ul>
                    {nasnet?.refreshed_at && <p className="mt-2 text-sm text-text-secondary">{t("vpn.dialog.renewed", { when: dayAtTime(nasnet.refreshed_at) })}</p>}
                </div>
            )}

            <Reveal open={!!failed}><Notes verdicts={[{ rule: "", level: "reject", message: failed }]} /></Reveal>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-4 [&>button]:max-md:h-11">
                {profile && !free && !on && <Button type="button" variant="ghost" className="-ms-3 me-auto text-destructive-text hover:text-destructive-text" loading={remove.isPending} onClick={() => void del()}>{t("vpn.dialog.delete")}</Button>}
                <Button type="button" variant="outline" onClick={onClose}>{t(on || broken ? "change.close" : "change.cancel")}</Button>
                {on
                    ? onTurnOff && <Button type="button" onClick={onTurnOff}>{t("lan.turnOff")}</Button>
                    : !broken && <Button type="submit" loading={save.isPending}>{t(profile ? "line.save" : "vpn.dialog.addGo")}</Button>}
            </div>
        </form>
    )
}

/** One box for a config file and for a wireguard:// link. */
function Paste({ text, replaces }: { text: ReturnType<typeof useVpnText>; replaces: boolean }) {
    const { t } = useTranslation("router")
    const file = useRef<HTMLInputElement>(null)
    const { raw, setRaw, config, verdicts, error, reading, check, readFile, forget } = text
    return (
        <div className="grid grid-cols-1 gap-2.5">
            <Field label={t("vpn.dialog.box")} hint={t(replaces ? "vpn.dialog.replaceHint" : "vpn.dialog.boxHint")} error={error || undefined}>
                {(c) => (
                    <Textarea
                        {...c}
                        dir="ltr"
                        spellCheck={false}
                        autoComplete="off"
                        className="min-h-36 font-mono text-xs"
                        placeholder={"[Interface]\nPrivateKey = ...\n\n[Peer]\nEndpoint = ..."}
                        value={raw}
                        onChange={(e) => { setRaw(e.target.value); forget() }}
                        onPaste={(e) => {
                            // read it at once: nobody should have to leave the box first
                            const box = e.currentTarget
                            setTimeout(() => void check(box.value), 0)
                        }}
                        onBlur={() => { if (!config && !error) void check(raw) }}
                    />
                )}
            </Field>
            <input
                ref={file}
                type="file"
                accept=".conf,.txt,text/plain"
                className="hidden"
                aria-label={t("vpn.dialog.file")}
                onChange={(e) => {
                    const picked = e.target.files?.[0]
                    e.target.value = ""
                    if (picked) void readFile(picked)
                }}
            />
            <Button type="button" variant="outline" size="sm" className="justify-self-start max-md:h-11" loading={reading} onClick={() => file.current?.click()}><Upload aria-hidden />{t("vpn.dialog.file")}</Button>
            <Reveal open={!!config}>
                {config && <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md bg-surface-alt p-3 text-sm">
                    <dt className="text-text-secondary">{t("vpn.dialog.server")}</dt>
                    <dd className="font-mono text-xs leading-5 break-all" dir="ltr">{config.peer.endpoint}</dd>
                    <dt className="text-text-secondary">{t("vpn.dialog.address")}</dt>
                    <dd className="font-mono text-xs leading-5 break-all" dir="ltr">{config.address}</dd>
                </dl>}
            </Reveal>
            {config?.notices?.map((n) => <p key={n} className="text-sm text-text-secondary"><bdi>{n}</bdi></p>)}
            <Reveal open={verdicts.length > 0}><Notes verdicts={verdicts} /></Reveal>
        </div>
    )
}

function ByHand({ config, onChange }: { config: WireGuardConfig; onChange: (config: WireGuardConfig) => void }) {
    const { t } = useTranslation("router")
    const keys = useGenerateVPNKeypair()
    const peer = (patch: Partial<WireGuardConfig["peer"]>) => onChange({ ...config, peer: { ...config.peer, ...patch } })
    const make = () => keys.mutate(undefined, {
        onSuccess: (made) => {
            onChange({ ...config, private_key: made.private_key })
            toast.success(t("vpn.dialog.keyMade"))
        },
        onError: (error) => toast.error(t("line.failed"), { description: error.message }),
    })
    const plain = { dir: "ltr", autoComplete: "off", spellCheck: false, className: "h-11 font-mono text-sm" } as const
    return (
        <div className="grid gap-5">
            <div className="grid grid-cols-1 gap-2">
                <Field label={t("vpn.dialog.privateKey")}>
                    {(c) => <SecretInput {...c} value={config.private_key} onChange={(e) => onChange({ ...config, private_key: e.target.value })} />}
                </Field>
                <Button type="button" variant="outline" size="sm" className="justify-self-start max-md:h-11" loading={keys.isPending} onClick={make}><KeyRound aria-hidden />{t("vpn.dialog.makeKey")}</Button>
                <Reveal open={!!keys.data} className="text-sm">
                    <p className="text-text-secondary">{t("vpn.dialog.givePublic")}</p>
                    <CopyableText text={keys.data?.public_key ?? ""} className="font-mono text-xs" />
                </Reveal>
            </div>
            <div className="grid items-start gap-5 sm:grid-cols-2 sm:gap-3">
                <Field label={t("vpn.dialog.server")}>
                    {(c) => <Input {...c} {...plain} placeholder="vpn.example.com:51820" value={config.peer.endpoint} onChange={(e) => peer({ endpoint: e.target.value })} />}
                </Field>
                <Field label={t("vpn.dialog.address")}>
                    {(c) => <Input {...c} {...plain} placeholder="10.66.0.2/32" value={config.address} onChange={(e) => onChange({ ...config, address: e.target.value })} />}
                </Field>
            </div>
            <Field label={t("vpn.dialog.publicKey")}>
                {(c) => <Input {...c} {...plain} value={config.peer.public_key} onChange={(e) => peer({ public_key: e.target.value })} />}
            </Field>
            <div className="grid items-start gap-5 sm:grid-cols-2 sm:gap-3">
                <Field label={t("vpn.dialog.psk")} hint={t("vpn.dialog.optional")}>
                    {(c) => <SecretInput {...c} value={config.peer.preshared_key ?? ""} onChange={(e) => peer({ preshared_key: e.target.value })} />}
                </Field>
                <Field label={t("vpn.dialog.dns")} hint={t("vpn.dialog.optional")}>
                    {(c) => <Input {...c} {...plain} placeholder="1.1.1.1" value={config.dns ?? ""} onChange={(e) => onChange({ ...config, dns: e.target.value })} />}
                </Field>
            </div>
        </div>
    )
}
