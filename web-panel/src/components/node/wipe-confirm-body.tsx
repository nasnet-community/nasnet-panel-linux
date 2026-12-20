import { useState } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { Trans, useTranslation } from "react-i18next"

// WipeConfirmBody owns its own `checked` state so the checkbox re-renders
// even though ConfirmDialog holds a frozen description snapshot.

export interface WipeConfirmBodyProps {
  nodeName: string
  onAlsoRemoveChange: (v: boolean) => void
  /** False for the built-in node: its record can't be removed. */
  canRemoveRecord?: boolean
}

export function WipeConfirmBody({ nodeName, onAlsoRemoveChange, canRemoveRecord = true }: WipeConfirmBodyProps) {
  const { t } = useTranslation("node")
  const [checked, setChecked] = useState(false)

  const handleChange = (v: boolean) => {
    setChecked(v)          // local re-render — checkbox visually flips
    onAlsoRemoveChange(v)  // parent writes to its ref for onConfirm closure
  }

  return (
    <div className="space-y-4">
      {/* Risk banner */}
      <div className="rounded-md border border-amber-500/30 bg-amber-500/6 px-4 py-3">
        <p className="font-mono text-[12px] font-semibold uppercase tracking-widest text-amber-400">
          {t("wipe.partiallyReversible")}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          <Trans
            t={t}
            i18nKey="wipe.removes"
            values={{ nodeName }}
            components={{ name: <span className="font-semibold text-foreground" /> }}
          />
          {canRemoveRecord ? t("wipe.recordKeptUnlessOptIn") : t("wipe.recordKept")}
        </p>
      </div>

      {/* What gets wiped */}
      <div>
        <p className="mb-2 font-mono text-[11px] uppercase tracking-widest text-muted-foreground/60">
          {t("wipe.affectedData")}
        </p>
        <ul className="grid grid-cols-2 gap-x-4 gap-y-1">
          {([
            "xrayConfigs",
            "wireguardKeys",
            "iptablesRules",
            "bashHistory",
            "sshHostKeys",
            "authLogs",
            "journals",
            "tmpFiles",
          ] as const).map((item) => (
            <li
              key={item}
              className="flex items-center gap-1.5 font-mono text-[12px] text-muted-foreground"
            >
              <span className="size-1 rounded-full bg-amber-500/70 shrink-0" />
              {t(`wipe.items.${item}`)}
            </li>
          ))}
        </ul>
      </div>

      {/* Panel record checkbox */}
      {canRemoveRecord && <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border/50 bg-muted/30 px-3 py-2.5">
        <Checkbox
          checked={checked}
          onCheckedChange={(v) => handleChange(!!v)}
          className="mt-0.5"
        />
        <div className="space-y-0.5">
          <p className="text-sm font-medium leading-none">
            {t("wipe.alsoRemove")}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("wipe.alsoRemoveHint")}
          </p>
        </div>
      </label>}
    </div>
  )
}
