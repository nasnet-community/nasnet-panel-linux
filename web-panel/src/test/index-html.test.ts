/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs"
import { expect, it } from "vitest"

// A file from public/ would be asked for without the panel's secret path.
it("takes every file of the first page from src", () => {
    const files = [...readFileSync("index.html", "utf8").matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1])
    expect(files).toContain("/src/assets/nasnet-logo.png")
    expect(files.filter((path) => !path.startsWith("/src/") || !existsSync(`.${path}`))).toEqual([])
})
