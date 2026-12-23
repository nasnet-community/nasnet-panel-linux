import { afterEach, expect, it, vi } from "vitest"
import { openPort } from "../ports"

afterEach(() => vi.unstubAllGlobals())

const answer = (response: Response) => vi.stubGlobal("fetch", vi.fn(async () => response))
const ask = () => openPort({ inbound_id: 12 }, 443, ["tcp"])

it("knows a panel without this address by the page it answers with", async () => {
    answer(new Response("<!doctype html>", { status: 200 }))
    expect(await ask()).toMatchObject({ state: "unknown", port: 443, protos: ["tcp"] })
})

it("takes any other broken answer for a closed port", async () => {
    answer(new Response("<h1>Bad gateway</h1>", { status: 502 }))
    expect(await ask()).toMatchObject({ state: "closed" })
    answer(Response.json({ success: true, data: { state: "something new" } }))
    expect(await ask()).toMatchObject({ state: "closed", port: 443, protos: ["tcp"] })
})
