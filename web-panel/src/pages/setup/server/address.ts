/** What people paste, cut down to the name: no scheme, path or port. */
export function cleanDomain(text: string): string {
    return text.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/:?#].*$/, "").replace(/\.$/, "")
}

/** Only the shape. Whether it leads here is the server's to say. */
export function looksLikeDomain(domain: string): boolean {
    if (isIPv4(domain) || domain.length > 253) return false
    return /^(?=.*\.)([\p{L}\p{N}]([\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?\.)+[\p{L}\p{N}-]*\p{L}[\p{L}\p{N}-]*$/u.test(domain)
}

export function isIPv4(text: string): boolean {
    const parts = text.split(".")
    return parts.length === 4 && parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)
}

/** Whether people outside can reach it. */
export function isPublicIPv4(ip: string): boolean {
    if (!isIPv4(ip)) return false
    const [a, b] = ip.split(".").map(Number)
    const closed = a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) ||
        (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)
    return !closed
}
