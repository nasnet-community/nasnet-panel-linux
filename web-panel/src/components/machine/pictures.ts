// Kept out of the bundle even when small, so only the pictures on screen are fetched.
const files = import.meta.glob<string>("@/assets/machine/*.webp", {
    eager: true,
    query: "?url&no-inline",
    import: "default",
})

const urls = new Map(
    Object.entries(files).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1).replace(".webp", ""), url]),
)

export type Theme = "light" | "dark"

export function pictureUrl(name: string, theme: Theme): string | undefined {
    return urls.get(`${name}-${theme}`)
}

export const pictureNames = () => [...urls.keys()]
