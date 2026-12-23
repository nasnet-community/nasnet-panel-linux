/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import i18n from "@/i18n"
import { AUDIT_ACTIONS, auditWords } from "@/lib/audit-actions"

const files = ["../internal", "../cmd"].flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter((f) => f.endsWith(".go") && !f.endsWith("_test.go"))
        .map((f) => ({ name: `${dir}/${f}`.replace("../", ""), code: readFileSync(`${dir}/${f}`, "utf8") })))
const all = (code: string, what: RegExp) => [...code.matchAll(what)].map((m) => m[1])

/** What an entry can be called in the Go code. */
const entries = files.flatMap(({ name, code }) => all(code, /AuditLog\{\s*([^\s}][^\n]*)/g).map((line) => ({ name, said: /^Action:\s*([^,]+),/.exec(line)?.[1] ?? line })))
const STARLINK = "internal/node/usecase/node_starlink.go"
const CERTIFICATES = "internal/node/handler/certificate_handler.go"

function written(): string[] {
    const dish = files.find((f) => f.name === STARLINK)!.code
    const orders = dish.slice(dish.indexOf("switch req.Action {"), dish.indexOf("ErrStarlinkUnknownAction\n\t}"))
    return [...new Set([
        ...files.flatMap(({ code }) => all(code, /AuditAction = "([^"]+)"/g)),
        ...entries.flatMap(({ said }) => all(said, /^"([^"]+)"$/g)),
        ...files.flatMap(({ code }) => all(code, /\.(?:audit|logAudit|logAuditWithValues)\((?:c|ctx), "([^"]+)"/g)),
        ...all(orders, /case "([^"]+)":/g).map((order) => `starlink_${order.replace(/-/g, "_")}`),
    ])].sort()
}

describe("the actions in the audit log", () => {
    it("are all the ones the Go side writes", () => {
        expect(written().length).toBeGreaterThan(50)
        expect([...AUDIT_ACTIONS].sort()).toEqual(written())
    })

    // A new way to name an action has to be read above too.
    it("are named in ways this test can read", () => {
        const odd = entries.filter(({ said }) => !/^(string\(.+\)|"[^"]+")$/.test(said)).map(({ name, said }) => `${name}: ${said}`)
        expect(odd).toEqual([
            `${CERTIFICATES}: action`,
            `${STARLINK}: "starlink_" + strings.ReplaceAll(req.Action`,
        ])
    })

    it.each(["en", "fa"])("each have their own words in %s", (lng) => {
        const t = i18n.getFixedT(lng, "logs")
        const words = AUDIT_ACTIONS.map((action) => auditWords(t, action))
        expect(AUDIT_ACTIONS.filter((action, i) => words[i] === action)).toEqual([])
        expect(new Set(words).size).toBe(words.length)
        if (lng === "fa") expect(words.filter((w) => !/[\u0600-\u06ff]/.test(w))).toEqual([])
    })
})
