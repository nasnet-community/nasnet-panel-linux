import type { ReactNode } from "react"
import { Button } from "@nasnet-community/ui"

interface PlainRowProps {
    /** Lets a link to the setting scroll here. */
    id?: string
    title: string
    value: ReactNode
    detail?: ReactNode
    action?: ReactNode
}

/** A setting in a plain list: its name, how it stands, and one button. Needs an @container around it. */
export function PlainRow({ id, title, value, detail, action }: PlainRowProps) {
    return (
        <div
            id={id && `group-${id}`}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-border/60 py-4 last:border-b-0 @min-[620px]:grid-cols-[176px_minmax(0,1fr)_auto]"
        >
            <h3 className="self-start text-base font-medium leading-5">{title}</h3>
            <div className="col-start-1 row-start-2 min-w-0 self-start @min-[620px]:col-start-2 @min-[620px]:row-start-1">
                <div className="leading-5 [overflow-wrap:anywhere]">{value}</div>
                {detail && <p className="mt-0.5 text-sm text-text-secondary">{detail}</p>}
            </div>
            {action && <div className="col-start-2 row-span-2 row-start-1 @min-[620px]:col-start-3 @min-[620px]:row-span-1">{action}</div>}
        </div>
    )
}

export function RowButton(props: React.ComponentProps<typeof Button>) {
    return <Button variant="outline" size="sm" className="max-md:h-11" {...props} />
}
