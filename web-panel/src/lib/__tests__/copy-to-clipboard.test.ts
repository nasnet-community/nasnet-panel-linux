import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { copyToClipboard } from "@/lib/utils"

// jsdom has no execCommand, and no page over plain http has navigator.clipboard.
const doc = document as unknown as { execCommand?: (command: string) => boolean }

describe("copyToClipboard over plain http", () => {
    let copied: { text: string; readOnly: boolean } | null

    beforeEach(() => {
        copied = null
        vi.stubGlobal("isSecureContext", false)
        doc.execCommand = () => {
            const field = document.activeElement as HTMLTextAreaElement
            copied = { text: field.value.slice(field.selectionStart, field.selectionEnd), readOnly: field.readOnly }
            return true
        }
        document.body.innerHTML = '<button id="page">Copy</button><div role="dialog"><button id="dialog">Copy</button></div>'
    })

    afterEach(() => {
        vi.unstubAllGlobals()
        delete doc.execCommand
        document.body.innerHTML = ""
    })

    it.each(["page", "dialog"])("copies all of it and gives the focus back to the button in the %s", async (id) => {
        const button = document.getElementById(id)!
        button.focus()
        expect(await copyToClipboard("vless://one\ntwo")).toBe(true)
        // Without readOnly an iPhone opens its keyboard.
        expect(copied).toEqual({ text: "vless://one\ntwo", readOnly: true })
        expect(document.activeElement).toBe(button)
        expect(document.querySelector("textarea")).toBeNull()
    })

    it("says so when the browser refuses", async () => {
        doc.execCommand = () => false
        document.getElementById("page")!.focus()
        expect(await copyToClipboard("x")).toBe(false)
        expect(document.activeElement?.id).toBe("page")
    })
})
