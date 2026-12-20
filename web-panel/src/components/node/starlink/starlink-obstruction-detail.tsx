import { useTranslation } from "react-i18next"
import i18n from "@/i18n"
import type { StarlinkObstructionMap, StarlinkStatus } from "@/lib/types"
import { formatDurationSecs } from "./starlink-helpers"
import { StarlinkObstructionMapView } from "./starlink-obstruction-map"
import { KeyValue } from "./starlink-ui"

interface StarlinkObstructionDetailProps {
    status: StarlinkStatus
    mapData: StarlinkObstructionMap
}

function frameLabel(frame: string): string {
    switch (frame) {
        case "FRAME_EARTH": return i18n.t("starlink:obstruction.frameEarth")
        case "FRAME_UT": return i18n.t("starlink:obstruction.frameDish")
        default: return i18n.t("starlink:obstruction.frameUnknown")
    }
}

export function StarlinkObstructionDetail({ status, mapData }: StarlinkObstructionDetailProps) {
    const { t } = useTranslation("starlink")
    // Empty / unreachable map → backend returns NumRows=0; nothing to render.
    const hasMap = mapData && mapData.num_rows > 0 && mapData.num_cols > 0 && mapData.snr && mapData.snr.length > 0

    return (
        <div className="space-y-4">
            {hasMap ? (
                <StarlinkObstructionMapView
                    data={{
                        ...mapData,
                        boresight_azimuth_deg: status.boresight_azimuth_deg,
                        attitude_estimation_state: status.attitude_estimation_state,
                    }}
                    compact={false}
                />
            ) : (
                <div className="flex items-center justify-center h-[280px] text-sm text-muted-foreground rounded-2xl border-2 border-dashed border-border">
                    {t("obstruction.none")}
                </div>
            )}
            <div className="space-y-2.5 border-t border-border pt-4">
                <KeyValue label={t("obstruction.avgDuration")}>{formatDurationSecs(status.avg_prolonged_obstruction_duration_s)}</KeyValue>
                <KeyValue label={t("obstruction.avgInterval")}>{formatDurationSecs(status.avg_prolonged_obstruction_interval_s)}</KeyValue>
                {hasMap && (
                    <>
                        <KeyValue label={t("obstruction.referenceFrame")}>{frameLabel(mapData.reference_frame)}</KeyValue>
                        {mapData.max_theta_deg > 0 && (
                            <KeyValue label={t("obstruction.fieldOfView")}>{t("obstruction.fromZenith", { deg: mapData.max_theta_deg.toFixed(0) })}</KeyValue>
                        )}
                        <KeyValue label={t("obstruction.grid")}>{mapData.num_cols}&times;{mapData.num_rows}</KeyValue>
                    </>
                )}
            </div>
        </div>
    )
}
