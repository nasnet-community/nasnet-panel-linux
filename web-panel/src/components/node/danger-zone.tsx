import { useRef, useState } from "react"
import { useNavigate } from "react-router"
import { toast } from "@/lib/toast"
import { useConfirm } from "@/components/ui/confirm-dialog"
import { NukeDialog } from "@/components/node/nuke-dialog"
import { WipeConfirmBody } from "@/components/node/wipe-confirm-body"
import { wipeNode } from "@/lib/api/nuke"
import { Eraser, MinusCircle, Zap } from "lucide-react"
import { DangerCard, DangerRow } from "@/components/settings-page/danger-card"
import { useTranslation } from "react-i18next"

// ─────────────────────────────────────────────────────────────────────────────

const PLANNED_PHASES = [
  "stop_xray",
  "wipe_xray",
  "wipe_wireguard",
  "wipe_xui",
  "flush_iptables",
  "clear_bash_history",
  "shred_ssh_host_keys",
  "wipe_known_hosts_and_authkeys",
  "wipe_auth_logs",
  "wipe_journals_and_var_log",
  "wipe_tmp",
  "disable_audit",
  "disable_coredumps",
  "scrub_swap",
  "drop_caches",
  "shred_root",
  "shred_tls_certs",
  "wipe_agent_state",
] as const

// ─────────────────────────────────────────────────────────────────────────────
// Props
// ─────────────────────────────────────────────────────────────────────────────

export interface DangerZoneProps {
  nodeId: number
  nodeName: string
  onDelete?: () => void | Promise<void>
  deleteLabel?: string
  /** the delete row runs a force delete */
  forceDelete?: boolean
  /** False for the built-in node: its record can't be removed. */
  canRemoveRecord?: boolean
  /** wipe and nuke run through the agent */
  online?: boolean
  /** the card's subtitle */
  note?: string
  title?: string
}

// ─────────────────────────────────────────────────────────────────────────────
// DangerZone
// ─────────────────────────────────────────────────────────────────────────────

export function DangerZone({ nodeId, nodeName, onDelete, deleteLabel, forceDelete, canRemoveRecord = true, online = true, note, title }: DangerZoneProps) {
  const { t } = useTranslation("node")
  const navigate = useNavigate()
  const confirm = useConfirm()

  const [nukeOpen, setNukeOpen] = useState(false)

  // The ref is read by the onConfirm closure to get the latest checkbox value.
  // WipeConfirmBody owns the visual state; it writes back here via onAlsoRemoveChange.
  const alsoRemoveHubRecordRef = useRef(false)

  const updateAlsoRemoveHubRecord = (v: boolean) => {
    alsoRemoveHubRecordRef.current = v
  }

  // ── Wipe handler ────────────────────────────────────────────────────────────
  async function handleWipe() {
    // Reset ref before opening (WipeConfirmBody resets its own visual state on mount)
    alsoRemoveHubRecordRef.current = false

    const confirmed = await confirm({
      variant: "warning",
      title: t("dangerZone.wipeTitle"),
      typeToConfirm: nodeName,
      confirmLabel: t("dangerZone.wipeNode"),
      cancelLabel: t("dangerZone.cancel"),
      description: (
        <WipeConfirmBody
          nodeName={nodeName}
          onAlsoRemoveChange={updateAlsoRemoveHubRecord}
          canRemoveRecord={canRemoveRecord}
        />
      ),
      onConfirm: async () => {
        const alsoRemove = alsoRemoveHubRecordRef.current
        const result = await wipeNode(nodeId, {
          alsoRemoveHubRecord: alsoRemove,
        })
        if (result.error) {
          toast.error(t("dangerZone.wipeError", { error: result.error }), {
            duration: 8000,
            action: {
              label: t("dangerZone.retry"),
              onClick: () => handleWipe(),
            },
          })
          throw new Error(result.error)
        }
        if (alsoRemove) {
          toast.success(t("dangerZone.wipedRemoved", { name: nodeName }))
          navigate("/nodes")
        } else {
          toast.success(t("dangerZone.wiped", { name: nodeName }))
        }
      },
    })

    // User cancelled — nothing to do
    void confirmed
  }

  const local = !canRemoveRecord
  const offline = online ? undefined : t("charts.needsOnline")

  return (
    <>
      <DangerCard note={note} title={title}>
          {onDelete && (
            <DangerRow
              icon={MinusCircle} tone="muted" title={deleteLabel || t("dangerZone.deleteNode")}
              text={t("dangerZone.deleteText")}
              button={(forceDelete ?? deleteLabel?.startsWith("Force")) ? t("dangerZone.forceDeleteButton") : t("dangerZone.deleteButton")} onClick={() => void onDelete()}
            />
          )}
          <DangerRow
            icon={Eraser} tone="warn" title={t("dangerZone.wipeNode")} why={offline} disabled={!online}
            text={local
              ? t("dangerZone.wipeTextLocal")
              : `${t("dangerZone.wipeText")}${canRemoveRecord ? t("dangerZone.wipeTextRemove") : ""}`}
            button={t("dangerZone.wipeButton")} onClick={() => void handleWipe()}
          />
          <DangerRow
            icon={Zap} tone="danger" title={t("dangerZone.nukeNode")} why={offline} disabled={!online}
            text={local
              ? t("dangerZone.nukeTextLocal", { count: PLANNED_PHASES.length })
              : t("dangerZone.nukeText", { count: PLANNED_PHASES.length })}
            button={t("dangerZone.nukeButton")} onClick={() => setNukeOpen(true)}
          />
      </DangerCard>

      {/* ── NukeDialog (mounted outside card to avoid z-index clipping) ── */}
      <NukeDialog
        open={nukeOpen}
        onOpenChange={setNukeOpen}
        nodeId={nodeId}
        nodeName={nodeName}
        plannedPhases={PLANNED_PHASES as unknown as string[]}
      />
    </>
  )
}

