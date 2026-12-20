interface PageHeaderProps {
    /** Read by screen readers only; pages show no visible title. */
    title: string
    /** Kept for callers; not shown. */
    description?: string
    actions?: React.ReactNode
}

export function PageHeader({ title, actions }: PageHeaderProps) {
    return (
        <>
            <h1 className="sr-only">{title}</h1>
            {actions && <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>}
        </>
    )
}
