import "@testing-library/jest-dom/vitest"

if (typeof window !== "undefined" && !window.matchMedia) {
    window.matchMedia = (query: string): MediaQueryList => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
    })
}

// jsdom has no pointer capture and no scrollIntoView; Radix's select calls both
// on open, so without these every option list stays shut in tests.
if (typeof window !== "undefined") {
    Element.prototype.hasPointerCapture ??= () => false
    Element.prototype.setPointerCapture ??= () => {}
    Element.prototype.releasePointerCapture ??= () => {}
    Element.prototype.scrollIntoView ??= () => {}
}

// Translations, so components read in English as they do by default.
import "@/i18n"
