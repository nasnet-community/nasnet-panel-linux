import { describe, expect, it } from "vitest"
import { resources } from "../index"

type Tree = { [key: string]: string | Tree }

function flat(tree: Tree, path = ""): [string, string][] {
    return Object.entries(tree).flatMap(([k, v]) => (typeof v === "string" ? [[path + k, v] as [string, string]] : flat(v, `${path}${k}.`)))
}
// Persian has no separate form for one, so plural endings may differ.
const base = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, "")
const keys = (tree: Tree) => [...new Set(flat(tree).map(([k]) => base(k)))].sort()

describe.each(Object.keys(resources.en) as (keyof typeof resources.en)[])("%s", (ns) => {
    const en = resources.en[ns] as Tree
    const fa = resources.fa[ns] as Tree

    it("has the same texts in both languages", () => {
        expect(keys(fa)).toEqual(keys(en))
    })

    it("has Latin digits, plain spaces for half ones, and no hamza on ه", () => {
        expect(flat(fa).filter(([, text]) => /[۰-۹٠-٩٪٫]|\u200c|\u0654|\u06c0/.test(text)).map(([k]) => k)).toEqual([])
    })
})
