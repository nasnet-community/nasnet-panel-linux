import type { ReactNode } from 'react'
import { BadgesSkeleton } from '../components/skeletons'
import { DatabaseBackup, Globe, Server, Users } from '../components/icons'
import { Tabs } from '../components/ui'
import { navigate, type RootTab } from '../hooks/useRoute'
import { useLang } from '../i18n'
import type { AppConfig } from '../lib/api'
import { AttentionList } from './Attention'
import { EntryCard, entryAttention } from './Entry'
import { RootSettingsTab, RoutesButton } from './RootSettingsTab'
import { NodesScreen } from './NodesScreen'
import { OutboundsScreen } from './OutboundsScreen'
import { SubscriptionsScreen } from './SubscriptionsScreen'

/** The first page: whether entry works, what needs attention, then the Nodes, Subscriptions, Outbounds and Settings tabs. */
export function RootScreen({ tab, config, onConfigChanged }: { tab: RootTab; config: AppConfig | null; onConfigChanged: () => void }) {
  const { t } = useLang()
  const icon = 'h-4 w-4 shrink-0'
  const tabs: [RootTab, string, ReactNode][] = [
    ['nodes', t('tabs.nodes'), <Server className={icon} />],
    ['subscriptions', t('tabs.subscriptions'), <Users className={icon} />],
    ['outbounds', t('tabs.outbounds'), <Globe className={icon} />],
    ['backup', t('tabs.backup'), <DatabaseBackup className={icon} />],
  ]
  return (
    <div className="flex flex-col gap-5">
      {!config && <BadgesSkeleton />}
      {config && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <EntryCard entry={config.entry} />
          <RoutesButton routes={config.entry.routes ?? []} />
        </div>
      )}
      {config && <AttentionList list={entryAttention(config.entry, t)} />}
      <Tabs vertical tight label={t('tabs.sections')} idBase="root" tabs={tabs} value={tab} onChange={(next) => navigate({ page: 'root', tab: next })}>
      <div role="tabpanel" id="root-panel" aria-labelledby={`root-${tab}`}>
        {tab === 'nodes' ? (
          <NodesScreen config={config} onChanged={onConfigChanged} />
        ) : tab === 'subscriptions' ? (
          <SubscriptionsScreen config={config} onChanged={onConfigChanged} />
        ) : tab === 'outbounds' ? (
          <OutboundsScreen />
        ) : (
          <RootSettingsTab config={config} onChanged={onConfigChanged} />
        )}
      </div>
      </Tabs>
    </div>
  )
}
