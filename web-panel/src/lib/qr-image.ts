/** The quiet edge a camera needs around a code, in cells. */
const MARGIN = 4
const MIN_PIXELS = 720

/** The code on the page as a PNG, black on white and big enough to be read off another screen. */
export function qrPng(code: SVGSVGElement): Promise<Blob> {
    const cells = code.viewBox.baseVal.width
    // A whole number of pixels to a cell keeps the edges sharp.
    const cell = Math.ceil(MIN_PIXELS / (cells + 2 * MARGIN))
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = cell * (cells + 2 * MARGIN)
    const ctx = canvas.getContext("2d")
    const dark = [...code.querySelectorAll("path")].at(-1)?.getAttribute("d")
    if (!ctx || !dark) return Promise.reject(new Error("no image"))
    ctx.fillStyle = "#fff"
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.setTransform(cell, 0, 0, cell, MARGIN * cell, MARGIN * cell)
    ctx.fillStyle = "#000"
    ctx.fill(new Path2D(dark))
    return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("no image"))), "image/png"))
}

/** "Sara - VPN.png", without what a file system refuses. */
export function qrFileName(name: string): string {
    // eslint-disable-next-line no-control-regex
    const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60)
    return `${clean ? `${clean} - ` : ""}VPN.png`
}

export function saveBlob(blob: Blob, name: string) {
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = name
    document.body.append(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
}
