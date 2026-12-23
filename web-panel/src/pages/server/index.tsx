import { useTranslation } from "react-i18next"
import { LocalNodeRedirect } from "@/components/node/local-node-redirect"
import { isLocalNode } from "@/lib/node-kind"
import { useCoreInbounds, useNodeInbounds, useNodes } from "@/lib/queries"
import { useAccountsByNode } from "@/lib/queries/use-accounts"
import type { Node } from "@/lib/types"
import { nameOf, onlineByConnection } from "./connections"
import { ConnectionsCard } from "./connections-card"
import { Hero, type OpenWay } from "./hero"
import { usePortNotes } from "./ports"
import { TelegramCard } from "./telegram-card"

/** The VPN server on one page, for Easy. */
export default function ServerPage() {
    const { data: nodes } = useNodes(true, { poll: 10_000 })
    const node = nodes?.find(isLocalNode)
    // It waits for the list too, and leads to the nodes when none is built in.
    return node ? <Server node={node} /> : <LocalNodeRedirect />
}

function Server({ node }: { node: Node }) {
    const { t } = useTranslation("server")
    const ports = usePortNotes()
    const inbounds = useNodeInbounds(node.id)
    const tunnels = useCoreInbounds(node.id)
    // Reading dataUpdatedAt redraws on every answer, so somebody who left doesn't stay online.
    const { data: accounts, dataUpdatedAt } = useAccountsByNode(node.id, { refetchInterval: 5000 })
    const online = accounts ? onlineByConnection(accounts, dataUpdatedAt) : null

    const ways: OpenWay[] = [
        ...(inbounds.data ?? []).filter((i) => !i.is_disabled).map((i) => ({ id: `c${i.id}`, name: nameOf(i, t), online: online && (online.get(i.id) ?? 0) })),
        // The proxy can't tell how many people use it.
        ...(tunnels.data ?? []).filter((i) => i.protocol === "mtproto" && !i.is_disabled).slice(0, 1).map((i) => ({ id: `t${i.id}`, name: t("telegram.title"), online: null, telegram: true })),
    ]

    return (
        <div className="flex flex-col gap-4 md:gap-6">
            <h1 className="sr-only">{t("page")}</h1>
            <Hero node={node} ways={ways} />
            <div className="grid items-start gap-4 md:gap-6 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
                <ConnectionsCard
                    nodeId={node.id}
                    inbounds={inbounds.data}
                    failed={inbounds.isError}
                    retry={() => void inbounds.refetch()}
                    tunnels={tunnels.data ?? []}
                    accounts={accounts}
                    online={online}
                    ports={ports}
                />
                <TelegramCard
                    node={node}
                    inbounds={inbounds.data}
                    tunnels={tunnels.data}
                    failed={tunnels.isError}
                    retry={() => void tunnels.refetch()}
                    ports={ports}
                />
            </div>
        </div>
    )
}
