import { afterEach, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import i18n from "@/i18n"
import { LanguagePicker } from "../language-menu"

afterEach(async () => {
    await i18n.changeLanguage("en")
})

it("changes the language with one press, and a second press changes nothing", async () => {
    render(<LanguagePicker />)
    const user = userEvent.setup()
    expect(screen.getByRole("radio", { name: "English" })).toBeChecked()

    await user.click(screen.getByRole("radio", { name: "فارسی" }))
    expect(screen.getByRole("radio", { name: "فارسی" })).toBeChecked()
    expect(document.documentElement).toHaveAttribute("dir", "rtl")

    await user.click(screen.getByRole("radio", { name: "فارسی" }))
    expect(screen.getByRole("radio", { name: "فارسی" })).toBeChecked()
})
