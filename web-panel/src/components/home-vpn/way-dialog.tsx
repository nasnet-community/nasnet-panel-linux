import { useId, useState } from "react"
import { useNavigate } from "react-router"
import { useTranslation } from "react-i18next"
import { Clock, QrCode } from "lucide-react"
import { SET_UP_VPN_SERVER } from "@/lib/home-vpn"
import type { HomeVPNView, HomeVPNWay } from "@/lib/types/home-vpn"
import { ChangeDialog } from "@/pages/setup/server/dialog"
import { Choice, Choices } from "@/pages/setup/server/parts"
import { Effects } from "./effects"
import { lineName, peopleNames } from "./story"

const WAYS: HomeVPNWay[] = ["public_ip", "vps"]

/** The other thing to connect through. It says what that costs before the wizard's step opens. */
export function WayDialog({ view, onClose }: { view: HomeVPNView; onClose: () => void }) {
    const { t } = useTranslation("homeVpn")
    const id = useId()
    const navigate = useNavigate()
    const [way, setWay] = useState<HomeVPNWay>(view.way === "vps" ? "public_ip" : "vps")
    const same = way === view.way
    const old = view.way || "public_ip"
    return (
        <ChangeDialog
            title={t("changeWay.title")}
            desc={t("changeWay.lead")}
            save={t(`changeWay.setUp.${way}`)}
            disabled={same}
            onSave={() => void navigate(`${SET_UP_VPN_SERVER}&way=${way}`)}
            onClose={onClose}
            className="md:max-w-[520px]"
        >
            <Choices label={t("fact.way")}>
                {WAYS.map((w) => (
                    <Choice
                        key={w}
                        name={id}
                        title={t(`way.${w}`)}
                        sub={t(`changeWay.sub.${w}`, { line: lineName(view) })}
                        tag={w === view.way ? t("inUse") : undefined}
                        checked={way === w}
                        onPick={() => setWay(w)}
                    />
                ))}
            </Choices>
            {!same && (
                <Effects
                    items={[
                        ...(view.people.length ? [[QrCode, t("changeWay.codes"), t("changeWay.codesSub", { names: peopleNames(view), count: view.people.length })] as [typeof QrCode, string, string]] : []),
                        [Clock, t("changeWay.nothing"), t(`changeWay.nothingSub.${old}`)],
                    ]}
                />
            )}
        </ChangeDialog>
    )
}
