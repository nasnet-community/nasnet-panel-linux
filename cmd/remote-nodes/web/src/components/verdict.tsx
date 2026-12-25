import type { ReactNode } from 'react'
import { Card, cx } from './ui'

export type VerdictTone = 'online' | 'warn' | 'danger' | 'idle'

// background, dot, value
const CHIP: Record<VerdictTone, [string, string, string]> = {
  online: ['bg-success-soft', 'bg-success', 'text-success-text'],
  warn: ['bg-warning-soft', 'bg-warning', 'text-warning-text'],
  danger: ['bg-destructive-soft', 'bg-destructive', 'text-destructive-text'],
  idle: ['bg-neutral-soft', 'bg-muted-foreground', 'text-foreground'],
}

export function VerdictChip({ tone, label, value, small = false }: { tone: VerdictTone; label: string; value: string; /** under a verdict's title: a smaller chip */ small?: boolean }) {
  const [bg, dot, text] = CHIP[tone]
  return (
    // the tint lies on the card's colour, or on the page's grey its text gets hard to read
    <li className="rounded-md bg-card">
      <span className={cx('flex items-center rounded-md', small ? 'gap-1.5 px-2 py-0.5 text-xs' : 'gap-2 px-3 py-1.5 text-sm', bg)}>
        <span className={cx('flex items-center text-muted-foreground', small ? 'gap-1.5' : 'gap-2')}>
          <span className={cx('rounded-full', small ? 'h-1.5 w-1.5' : 'h-2 w-2', dot)} />
          {label}
        </span>
        <b className={cx('font-semibold', text)}>{value}</b>
      </span>
    </li>
  )
}

/** A verdict in a sentence ("Entry is on"), when it was checked, and one chip per part it rests on. */
export function VerdictCard({ title, note, noteTone, chips }: { title: string; note: ReactNode; noteTone?: 'warn'; chips: ReactNode }) {
  return (
    <section>
      <Card className="p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 className="text-lg font-semibold">{title}</h2>
          <span className={cx('text-xs', noteTone === 'warn' ? 'text-warning-text' : 'text-muted-foreground')}>{note}</span>
        </div>
        <ul className="mt-3 flex flex-wrap gap-2">{chips}</ul>
      </Card>
    </section>
  )
}
