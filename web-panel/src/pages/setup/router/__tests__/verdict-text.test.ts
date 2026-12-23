import { afterEach, describe, expect, it } from "vitest"
import i18n from "@/i18n"
import { planRefused } from "@/test/fixtures/setup"
import { verdictText } from "../use-plan"

const says = (rule: string, level: "reject" | "warn" | "confirm", message: string) => verdictText({ rule, level, message, field: "" })
const noHome = "This router gets no home network, so the panel only opens over an internet line. Type CONFIRM to continue."

afterEach(async () => void (await i18n.changeLanguage("en")))

describe("what the router says about the answers", () => {
    it("leaves out the word to type", () => {
        expect(says("setup_home", "confirm", noHome)).toBe("This router gets no home network, so the panel only opens over an internet line.")
    })

    it("is in Persian for the sentence, else for the rule, else as it came", async () => {
        await i18n.changeLanguage("fa")
        expect(says("setup_home", "confirm", noHome)).toBe("این روتر شبکه خانه ندارد، پس پنل فقط از راه یک خط اینترنت باز می شود.")
        expect(says("V32", "warn", "This VPN only carries 10.0.0.0/8. It cannot join the pool: every member has to carry everything.")).toBe(i18n.t("router:change.rule.V32_warn"))
        expect(says("V35", "reject", "\"Home\" already listens on port 51820.")).toMatch(/^یک VPN روشن دیگر/)
        expect(says("V99", "warn", planRefused.verdicts[0].message)).toBe(planRefused.verdicts[0].message)
    })
})
