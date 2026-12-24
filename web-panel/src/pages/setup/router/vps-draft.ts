import type { VPSLogin } from "@/lib/types/home-vpn"
import { ipNumber } from "./rules"

/** A login as it is typed. It goes from the field to the router and is never kept. */
export interface LoginDraft {
    by: "password" | "key"
    password: string
    key: string
    phrase: string
}

export const NO_LOGIN: LoginDraft = { by: "password", password: "", key: "", phrase: "" }

export const typedLogin = (d: LoginDraft) => (d.by === "key" ? d.key.trim() !== "" : d.password !== "")

/** Only the chosen kind, or a password typed before would go along with the key. */
export const loginOf = (user: string, d: LoginDraft): VPSLogin => d.by === "key"
    ? { user, password: "", key: `${d.key.trim()}\n`, key_passphrase: d.phrase }
    : { user, password: d.password, key: "", key_passphrase: "" }

/** "192.0.2.45", or "192.0.2.45:2222" for another SSH port. */
export function readVPSAddress(text: string): { address: string; sshPort: number } | null {
    const [address, port = "22", ...more] = text.trim().split(":")
    const sshPort = Number(port)
    const good = more.length === 0 && ipNumber(address) !== null && /^\d{1,5}$/.test(port) && sshPort > 0 && sshPort <= 65535
    return good ? { address, sshPort } : null
}

export const vpsAddressText = ({ address, sshPort }: { address: string; sshPort: number }) => (address && sshPort !== 22 ? `${address}:${sshPort}` : address)
