/** What leads to the panel at its new address. Only ever in memory. */
export interface Handover {
    urls: string[]
    token: string
}

/** Opening this keeps the setup. The part after # never leaves the browser. */
export const keepUrl = (url: string, token: string) => `${url.replace(/\/$/, "")}/setup/keep${token ? `#${token}` : ""}`
