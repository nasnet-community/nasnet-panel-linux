import type { LucideIcon } from "lucide-react"

/** What a change does to things, before it is made. */
export function Effects({ items }: { items: [LucideIcon, title: string, text: string][] }) {
    return (
        <ul className="rounded-lg border border-border bg-surface-alt px-4 py-1">
            {items.map(([Icon, title, text]) => (
                <li key={title} className="grid grid-cols-[18px_minmax(0,1fr)] gap-x-3 border-border py-3 not-first:border-t">
                    <Icon aria-hidden className="mt-px size-[18px] text-text-secondary" />
                    <div>
                        <p className="text-base leading-5 font-medium">{title}</p>
                        <p className="mt-0.5 text-sm text-pretty text-text-secondary">{text}</p>
                    </div>
                </li>
            ))}
        </ul>
    )
}
