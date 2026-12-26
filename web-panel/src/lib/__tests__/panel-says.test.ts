/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import { commandIn, panelSays } from "@/lib/panel-says"
import codes from "../../../../internal/homevpn/domain/testdata/codes.json"
import verdicts from "../../../../internal/homevpn/domain/testdata/verdicts.json"

const go = (path: string) => readFileSync(`../internal/${path}`, "utf8").replace(/^\s*\/\/.*$|`[^`\n]*`/gm, "")
const all = (code: string, what: RegExp) => [...code.matchAll(what)].map((m) => m[1])
/** What Go would make of it. */
const filled = (text: string) => text.replaceAll("%s", "eth7").replaceAll("%q", '"eth7"').replaceAll("%d", "7")
/** A sentence, also one that goes on after a name or before one. */
const sentences = (code: string) => all(code, /"((?:[A-Z]|%s |%q | (?=[a-z]))[^"\\]*[.:] ?)"/g).map((text) =>
    filled(`${text.startsWith(" ") ? "eth7" : ""}${text}${/[:] $/.test(text) ? "eth7" : ""}`).replace(/ Type CONFIRM to continue\.$/, ""))

const body = (code: string, name: string) => new RegExp(`^func (?:\\(\\w+ \\*?\\w+\\) )?${name}\\([\\s\\S]*?^}`, "m").exec(code)![0]

beforeEach(async () => void (await i18n.changeLanguage("fa")))
afterEach(async () => void (await i18n.changeLanguage("en")))

const unknown = (said: string[]) => [...new Set(said)].filter((text) => panelSays(text) === text)

describe("what the panel says, in Persian", () => {
    it.each([
        "network/usecase/setup_draft.go", "network/usecase/setup_run.go", "network/usecase/setup_vpn.go", "network/usecase/setup_ops.go",
        "network/usecase/nasnet.go", "network/usecase/flow_mismatch.go", "network/domain/wan.go",
        "setup/usecase/run.go", "setup/usecase/certificate.go", "setup/usecase/open_port.go",
    ])("has every sentence of %s", (path) => {
        const said = sentences(go(path)).filter((text) => text !== "Nothing was changed. ")
        expect(said.length).toBeGreaterThan(1)
        expect(unknown(said)).toEqual([])
    })

    it("has what the setup asks other files for", () => {
        const server = go("setup/usecase/server.go")
        const said = [
            ...["leadsHere", "portTaken"].flatMap((name) => sentences(body(server, name))),
            ...sentences(body(go("setup/usecase/ports.go"), "PortFree")),
            ...all(body(server, "leadsHere"), /c\.Domain\+"([^"]+)"/g).map((text) => `eth7${text}`),
            filled(all(body(server, "cantRead"), /"([^"]+%s)"/g)[0]),
            ...all(go("network/domain/validate.go"), /(?:reject|warn)\("WAN_\w+", "([^"]+)"/g).map(filled),
            ...all(go("network/usecase/wifi_plan.go"), /bothBandsNeed = "([^"]+)"/g),
            ...all(go("network/domain/wifi_name.go"), /return reject\("([^"]+)"\)/g),
            ...[...new Set(all(go("network/domain/wifi_name.go"), /\{"\w+", "([^"]+)", \w+\}/g))].map((why) => `This name can’t contain “x”. Everyone nearby can read it and ${why}.`),
            ...["network/domain/setup.go", "setup/domain/server.go"].flatMap((path) => all(go(path), /Err\w+\s*= errors\.New\("([^"]+)"\)/g)),
            ...all(go("network/domain/vpn.go"), /(?:ErrMultiplePeers|ErrNoIPv4Address|ErrNotWireGuard|ErrBadKey|ErrBadEndpoint)\s*= errors\.New\("([^"]+)"\)/g),
        ]
        expect(said.length).toBeGreaterThan(25)
        expect(unknown(said)).toEqual([])
    })

    it("has a text for every rule the network page can meet", () => {
        const code = ["network/domain/validate.go", "network/domain/portmap.go", "network/usecase/vpn.go", "network/usecase/wifi_plan.go"].map(go).join("\n")
        const rules = [
            ...[...code.matchAll(/\b(reject|warn|confirm)\("((?:V\d+|WIFI_\w+))"/g)].map(([, level, rule]) => `${rule}_${level}`),
            ...[...code.matchAll(/Rule: "(V\d+)", Level: domain\.Level(\w+)/g)].map(([, rule, level]) => `${rule}_${level.toLowerCase()}`),
        ]
        expect(rules.length).toBeGreaterThan(40)
        expect([...new Set(rules)].filter((rule) => !i18n.exists(`router:change.rule.${rule}`))).toEqual([])
    })

    it("has every sentence of the VPN server", () => {
        const params: Record<string, string> = { port: "443", holder: "nginx", why: "no room left", what: "the upload" }
        const said = [
            ...Object.values(codes.errors).map((text) => text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => params[name])),
            ...Object.values(verdicts).map(({ message }) => message),
            // ErrUntouched is only a mark for the panel itself.
            ...all(go("homevpn/domain/run.go"), /Err(?!Untouched)\w+\s*= errors\.New\("([^"]+)"\)/g),
            ...["keep", "vps_update"].flatMap((name) => all(go(`homevpn/usecase/${name}.go`), /[eE]rr\w+ = errors\.New\("([^"]+)"\)/g)),
            ...all(go("homevpn/delivery/http/handler.go"), /(?:unreadable|broken)\s*= "([^"]+)"/g),
            ...all(go("homevpn/delivery/http/handler.go"), /httputil\.Error\(c, [\w.]+, "([^"]+)"\)/g),
            ...all(go("network/domain/caller.go"), /errors\.New\("([^"]+)"\)/g),
            ...all(go("network/usecase/panel_access.go"), /const say\w+ = "([^"]+)"/g),
        ]
        expect(said.length).toBeGreaterThan(30)
        expect(unknown(said)).toEqual([])
    })

    // They stand inside a sentence, so they are found by where the Go side puts them.
    it("has every reason the VPN server gives inside a sentence", () => {
        const code = readdirSync("../internal/homevpn", { recursive: true, encoding: "utf8" })
            .filter((f) => f.endsWith(".go") && !f.endsWith("_test.go"))
            .map((f) => go(`homevpn/${f}`)).join("\n")
        const said = [
            "another program", "the modem", "the VPS's firewall",
            "its address is not in Iran", "this login has no root rights", "this user has no admin rights", "its system is not supported", "this system isn't supported",
            "another VPN server runs on it", "Xray already runs on it", "no room left", "a tool the install needs is missing", "a program it needs is missing", "its firewall can't be opened",
            "the files it needs", "the certificate", "the first files", "the upload", "the start", "the call to port %d", "the last check", "the first look",
            ...all(code, /(?:\bwhy\(|"why": |\bVPS\w+:\s+|\b(?:someProgram|otherUser)\s*= |\bby = )"([^"]+)"/g),
            ...all(code, /(?:return |Sprintf\(|problem\(ctx, err, )"(the [^":]+)"/g),
        ].map(filled)
        expect(unknown(said)).toEqual([])
        expect(panelSays("This VPS can't be used: no room left.")).toBe("از این VPS نمی شود استفاده کرد: جای خالی ندارد.")
        expect(panelSays("The install stopped at the call to port 443. Nothing is left on the VPS.")).toBe("نصب در این مرحله متوقف شد: امتحان پورت 443. چیزی روی VPS نمانده است.")
    })

    it("puts names in, and turns the ones it knows", () => {
        expect(panelSays("eth0 is already used for the home Wi-Fi.")).toBe("\u200f\u2066eth0\u2069 از قبل برای وای فای خانه استفاده می شود.")
        expect(panelSays("192.168.1.x can't be used here, Starlink already has it.")).toBe("\u200f\u2066192.168.1.x\u2069 را اینجا نمی شود استفاده کرد، استارلینک آن را دارد.")
        expect(panelSays("خط من couldn't be set up, so everything is back as it was.")).toBe("خط من راه نیفتاد، برای همین همه چیز مثل قبل شد.")
    })

    it("leaves a name in quotes as it was typed", () => {
        expect(panelSays("This name can’t contain “Starlink”. Everyone nearby can read it and guess what this home uses.")).toBe("در این نام نباید «\u2066Starlink\u2069» باشد. همه اطراف آن را می بینند.")
        expect(panelSays("Couldn't join the Wi-Fi \"Starlink\" yet.")).toBe("هنوز به وای فای «\u2066Starlink\u2069» وصل نشد.")
    })

    it("turns a sentence inside another one", () => {
        expect(panelSays("Nothing was changed. The router is busy with another change. Try again.")).toBe("چیزی تغییر نکرد. روتر مشغول تغییر دیگری است. دوباره امتحان کنید.")
        expect(panelSays("The certificate for vpn.example.com couldn't be made. Let's Encrypt was asked too often. Try again in 3 hours. Some of it is still there; the panel removes it at its next start."))
            .toBe("گواهی \u2066vpn.example.com\u2069 ساخته نشد. زیادی از Let's Encrypt درخواست شده است. 3 ساعت دیگر دوباره امتحان کنید. بخشی از آن هنوز مانده است و پنل دفعه بعد که روشن شود پاکش می کند.")
    })

    it("knows what the router refuses on the Wi-Fi, VPN and DNS pages", () => {
        for (const [said, farsi] of [
            ["this Wi-Fi network isn't there any more", "این شبکه وای فای دیگر وجود ندارد"],
            ["the home Wi-Fi is off already", "وای فای خانه از قبل خاموش است"],
            ["turn this VPN on first", "اول این VPN را روشن کنید"],
            ["only 2 VPNs are on, so there is no such role", "فقط 2 VPN روشن است، پس چنین نقشی وجود ندارد"],
            ['both Wi-Fi cards share the name "Attic", so they need the same password', "هر دو کارت وای فای نام \u2066Attic\u2069 را دارند، پس باید رمزشان هم یکی باشد"],
            ["this router has no free network left for guests; change the addresses of the home network", "در این روتر شبکه آزادی برای مهمان ها نمانده است؛ آدرس های شبکه خانه را عوض کنید"],
            ["the DNS forwarder didn't start; check `journalctl -u nasnet-dns.service`", "سرویس DNS روشن نشد؛ این دستور دلیلش را نشان می دهد: \u2066journalctl -u nasnet-dns.service\u2069"],
        ]) expect(panelSays(said).replace(/[\u200e\u200f\u2067]/g, "")).toBe(farsi)
    })

    it("leaves what it doesn't know as it came", () => {
        expect(panelSays("port 443 is in the way of something new")).toBe("port 443 is in the way of something new")
        expect(panelSays("")).toBe("")
    })

    it("leaves English alone", async () => {
        await i18n.changeLanguage("en")
        expect(panelSays("eth0 is already used for the home Wi-Fi.")).toBe("eth0 is already used for the home Wi-Fi.")
    })
})

describe("a command to run by hand", () => {
    it("comes out of the sentence whole", () => {
        expect(commandIn("ufw on this server couldn't be read, so the panel can't open the port. Open it by hand: sudo ufw allow 443/tcp && sudo ufw allow 443/udp")).toBe("sudo ufw allow 443/tcp && sudo ufw allow 443/udp")
        expect(commandIn("ufw didn't accept the rule for port 443.")).toBeUndefined()
        expect(commandIn(undefined)).toBeUndefined()
    })
})
