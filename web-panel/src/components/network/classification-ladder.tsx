import { useTranslation } from "react-i18next"

interface Props {
    domesticLabel: string
    foreignLabel: string
}

/** Which way a site goes, in the order the router decides it. */
export function ClassificationLadder({ domesticLabel, foreignLabel }: Props) {
    const { t } = useTranslation("router")
    const rungs = [
        { key: "address", detail: t("ladder.addressDetail"), over: domesticLabel },
        { key: "private", detail: t("ladder.privateDetail"), over: domesticLabel },
        { key: "rest", detail: t("ladder.restDetail"), over: foreignLabel },
    ]
    return (
        <>
            <ol className="divide-y divide-border-subtle border-y border-border-subtle">
                {rungs.map((r, i) => (
                    <li key={r.key} className="flex gap-4 py-3 text-sm">
                        <span aria-hidden className="w-4 shrink-0 text-text-secondary tabular-nums">{i + 1}</span>
                        <div className="min-w-0">
                            <p className="font-semibold">{t(`ladder.${r.key}`)}</p>
                            <p className="mt-0.5 text-text-secondary">{r.detail}</p>
                            <p className="mt-0.5 text-text-secondary">{t("ladder.over", { line: r.over })}</p>
                        </div>
                    </li>
                ))}
            </ol>
            <p className="mt-3 text-sm text-text-secondary">{t("ladder.footer")}</p>
        </>
    )
}
