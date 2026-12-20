import type { RefObject } from "react"
import { Search, X } from "lucide-react"
import type { AccessHistorySearchKind } from "@/lib/types"
import { Kbd } from "./bits"
import { useTranslation } from "react-i18next"

export const KINDS: { v: AccessHistorySearchKind; label: string }[] = [
    { v: "domain", label: "accessHistory.kinds.accepted" },
    { v: "rejected_domain", label: "accessHistory.kinds.rejected" },
    { v: "source_ip", label: "accessHistory.kinds.sourceIp" },
]

export const MATCH_OPTIONS = [
    { value: "contains" as const, label: "accessHistory.match.contains", title: "accessHistory.match.containsTitle" },
    { value: "domain" as const, label: "accessHistory.match.domain", title: "accessHistory.match.domainTitle" },
]

interface Props {
    inputRef: RefObject<HTMLInputElement | null>
    value: string
    onChange: (v: string) => void
    placeholder: string
}

/** The page's search box; "/" focuses it from anywhere on the page. */
export function SearchBar({ inputRef, value, onChange, placeholder }: Props) {
    const { t } = useTranslation("logs")
    return (
        <div className="relative w-full sm:w-96">
            <label htmlFor="ah-search" className="sr-only">{t("accessHistory.searchPlaceholder")}</label>
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <input
                ref={inputRef}
                id="ah-search"
                value={value}
                onChange={e => onChange(e.target.value)}
                placeholder={placeholder}
                autoComplete="off"
                spellCheck={false}
                className="h-9 w-full rounded-md border border-border bg-surface ps-9 pe-10 text-base outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground hover:border-border-strong focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20 md:text-sm"
            />
            {value ? (
                <button
                    type="button"
                    aria-label={t("accessHistory.clearSearch")}
                    onClick={() => { onChange(""); inputRef.current?.focus() }}
                    className="absolute end-1.5 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                    <X className="size-3.5" />
                </button>
            ) : (
                <span className="pointer-events-none absolute end-2.5 top-1/2 hidden -translate-y-1/2 sm:block"><Kbd>/</Kbd></span>
            )}
        </div>
    )
}
