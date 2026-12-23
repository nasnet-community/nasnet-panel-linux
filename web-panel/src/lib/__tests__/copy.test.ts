import { beforeEach, describe, expect, it, vi } from "vitest"
import { copyAndSay } from "@/lib/copy"
import { toast } from "@/lib/toast"
import { copyToClipboard } from "@/lib/utils"

vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/utils", () => ({ copyToClipboard: vi.fn() }))

describe("copyAndSay", () => {
    beforeEach(() => vi.clearAllMocks())

    it("says it is copied once it is", async () => {
        vi.mocked(copyToClipboard).mockResolvedValue(true)
        expect(await copyAndSay("203.0.113.24", "IP copied", "203.0.113.24")).toBe(true)
        expect(toast.success).toHaveBeenCalledWith("IP copied", { description: "203.0.113.24" })
        expect(toast.error).not.toHaveBeenCalled()
    })

    it("says so when the browser refuses", async () => {
        vi.mocked(copyToClipboard).mockResolvedValue(false)
        expect(await copyAndSay("vless://a", "Link copied")).toBe(false)
        expect(toast.error).toHaveBeenCalledWith("Couldn't copy")
        expect(toast.success).not.toHaveBeenCalled()
    })
})
