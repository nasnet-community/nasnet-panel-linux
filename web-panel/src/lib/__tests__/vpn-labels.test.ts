import { describe, expect, it } from "vitest"
import { detectFormat } from "@/lib/vpn-labels"

describe("detectFormat", () => {
    it("knows a link from a config", () => {
        expect(detectFormat("wireguard://key@host:51820")).toBe("uri")
        expect(detectFormat("  WIREGUARD://key@host:51820  ")).toBe("uri")
        expect(detectFormat("wg://key@host:51820")).toBe("uri")
        expect(detectFormat("[Interface]\nPrivateKey = x")).toBe("conf")
        expect(detectFormat("\n [interface] \n")).toBe("conf")
        expect(detectFormat("hello")).toBe("")
        expect(detectFormat("")).toBe("")
    })
})
