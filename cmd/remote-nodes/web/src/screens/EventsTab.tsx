import { DataTable } from '@nasnet-community/ui'
import { History } from '../components/icons'
import { useNow } from '../hooks/usePoll'
import { useLang } from '../i18n'
import type { NodeEvent } from '../lib/api'
import { eventLabel } from '../lib/node'

/** A node's or the router's Events tab: what happened to it lately, newest first, in a card as nasnet-panel's tables are. */
export function EventsTab({ events }: { events: readonly NodeEvent[] | null | undefined }) {
  const { t, fmt } = useLang()
  const now = useNow(1000)
  const rows = [...(events ?? [])].map((e, i) => ({ e, key: `${e.at}-${i}` })).sort((a, b) => Date.parse(b.e.at) - Date.parse(a.e.at))
  return (
    <section aria-labelledby="events-title" className="flex flex-col gap-4 rounded-lg border border-border bg-card p-6 text-card-foreground shadow-sm max-sm:p-4">
      <h2 id="events-title" className="flex items-center gap-2 text-base font-semibold">
        <History className="h-4 w-4" />
        {t('section.events')}
      </h2>
      <DataTable
        rows={rows}
        rowKey={(r) => r.key}
        empty={<p className="p-6 text-center text-sm text-muted-foreground">{t('events.none')}</p>}
        columns={[
          {
            key: 'when',
            header: t('events.col.when'),
            width: '160px',
            sortValue: (r) => Date.parse(r.e.at),
            className: 'whitespace-nowrap text-muted-foreground',
            cell: ({ e }) => <time dateTime={e.at} title={fmt.date(e.at)}>{fmt.relative(e.at, now)}</time>,
          },
          {
            key: 'event',
            header: t('events.col.event'),
            sortValue: (r) => eventLabel(t, r.e.kind),
            className: 'font-medium',
            cell: ({ e }) => eventLabel(t, e.kind),
          },
          {
            key: 'detail',
            header: t('events.col.detail'),
            className: 'text-muted-foreground',
            cell: ({ e }) => (e.detail ? <span dir="auto" className="break-words">{e.detail}</span> : '–'),
          },
        ]}
      />
    </section>
  )
}
