import { afterEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import { rateText, sizeText } from "@/lib/net-format"

afterEach(() => i18n.changeLanguage("en"))

describe("amounts and rates", () => {
    it("rounds the way people read them", () => {
        expect(sizeText(21.34 * 1024 ** 3)).toBe("21.3 GB")
        expect(sizeText(412 * 1024 ** 2)).toBe("0.4 GB")
        expect(sizeText(40 * 1024 ** 2)).toBe("40 MB")
        expect(sizeText(0)).toBe("0 KB")
        expect(rateText(18_200_000)).toBe("18.2 Mb/s")
        expect(rateText(240_000_000)).toBe("0.2 Gb/s")
        expect(rateText(40_000)).toBe("40 kb/s")
    })

    // 105 to 512 KB used to read "0 MB"
    it("never says 0 for something that isn't", () => {
        expect(sizeText(200 * 1024)).toBe("200 KB")
        expect(sizeText(1000 * 1024)).toBe("1 MB")
        expect(sizeText(300)).toBe("1 KB")
        for (let n = 1; n < 1e15; n *= 1.07) {
            expect(sizeText(n)).toMatch(/^(?!0(\.0)? )[\d.]{1,5} [KMGT]B$/)
            expect(rateText(n) ?? "quiet").not.toMatch(/^0(\.0)? /)
        }
    })

    it("has no rate for a device that only says it is there", () => {
        expect(rateText(900)).toBeNull()
    })

    it("keeps the number in front of its unit in Persian", async () => {
        await i18n.changeLanguage("fa")
        expect(rateText(18_200_000)).toBe("\u206618.2 Mb/s\u2069")
    })
})
