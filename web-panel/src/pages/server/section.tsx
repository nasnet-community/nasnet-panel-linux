import type { ReactNode, Ref } from "react"

interface SectionProps {
    id: string
    title: string
    /** At the end of the title's line. */
    end?: ReactNode
    titleRef?: Ref<HTMLHeadingElement>
    children: ReactNode
}

export function Section({ id, title, end, titleRef, children }: SectionProps) {
    return (
        <section aria-labelledby={id} className="rounded-xl border border-border bg-surface shadow-sm">
            <div className="flex min-h-[42px] items-center justify-between gap-4 px-4 pt-4 md:px-6 md:pt-[18px]">
                <h2 id={id} ref={titleRef} tabIndex={titleRef ? -1 : undefined} className="text-[15px] leading-6 font-semibold outline-none">{title}</h2>
                {end}
            </div>
            <div className="px-4 pt-2 pb-4 md:px-6 md:pt-3 md:pb-5">{children}</div>
        </section>
    )
}
