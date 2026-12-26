import { useMemo, useState, type MouseEvent } from 'react'
import type { HistoryCategory, HistoryEntry } from '@/lib/historyCodec.ts'
import { Button } from '@/components/ui/Button.tsx'
import { IconButton } from '@/components/ui/IconButton.tsx'
import { EmptyState, PanelActions, SidePanel } from '@/components/ui/SidePanel.tsx'
import { Notice } from '@/components/ui/Text.tsx'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'

const CATEGORY_LABELS: Record<HistoryCategory, string> = {
  text: 'Text',
  image: 'Image',
  vector: 'Shape',
  object: 'Object',
  page: 'Page',
  comment: 'Comment',
  redaction: 'Redaction',
  bookmark: 'Bookmark',
  link: 'Link',
  form: 'Form',
  signature: 'Signature',
  theme: 'Theme',
  protection: 'Protection',
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function pageSummary(pageIds: readonly string[], pageNumbers: ReadonlyMap<string, number>): string | null {
  if (pageIds.length === 0) return null
  const numbers = pageIds
    .map((id) => pageNumbers.get(id))
    .filter((num): num is number => num !== undefined)
    .sort((left, right) => left - right)
  if (numbers.length === 1) return `p. ${numbers[0]}`
  if (numbers.length > 1) return `${numbers.length} pages`
  return pageIds.length === 1 ? '1 page' : `${pageIds.length} pages`
}

interface HistoryCardProps {
  entry: HistoryEntry
  index: number
  isCurrent: boolean
  isFuture: boolean
  busy: boolean
  pageNumbers: ReadonlyMap<string, number>
  onJump: (index: number) => void
  onToggle: (id: string) => void
  onDelete: (id: string) => void
}

function HistoryCard({ entry, index, isCurrent, isFuture, busy, pageNumbers, onJump, onToggle, onDelete }: HistoryCardProps) {
  const pageHint = pageSummary(entry.pageIds, pageNumbers)
  const meta = [CATEGORY_LABELS[entry.category], pageHint, formatTime(entry.timestamp)].filter(Boolean).join(' · ')

  const cardStyle = isCurrent
    ? 'border-ink-strong bg-canvas shadow-[inset_3px_0_0_var(--color-ink-strong)]'
    : isFuture
      ? 'border-dashed border-menu-border bg-canvas/35 hover:border-ink-muted hover:bg-canvas/60'
      : entry.enabled
        ? 'border-separator bg-surface hover:border-menu-border hover:bg-canvas/40'
        : 'border-separator bg-canvas/50 hover:border-menu-border'

  const titleStyle = !entry.enabled
    ? 'text-ink-muted line-through'
    : isFuture
      ? 'text-ink-muted'
      : 'text-ink-strong'

  const toggle = (event: MouseEvent) => {
    event.stopPropagation()
    if (!busy) onToggle(entry.id)
  }

  const remove = (event: MouseEvent) => {
    event.stopPropagation()
    if (!busy) onDelete(entry.id)
  }

  const jump = () => {
    if (!busy) onJump(index)
  }

  return (
    <li>
      <div
        role="button"
        tabIndex={busy ? -1 : 0}
        aria-current={isCurrent ? 'step' : undefined}
        aria-disabled={busy || undefined}
        className={`flex min-h-[60px] items-center gap-2 rounded-lg border px-3 py-2.5 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ink-strong ${busy ? 'cursor-default' : 'cursor-pointer'} ${cardStyle}`}
        onClick={jump}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            jump()
          }
        }}
      >
        <div className="min-w-0 flex-1 pl-0.5">
          <div className="flex items-center gap-1.5">
            <span className={`truncate text-[13px] leading-[18px] font-bold ${titleStyle}`}>{entry.label}</span>
            {entry.nonReplayable && (
              <span className="flex-none rounded border border-separator bg-surface px-1.5 py-0.5 text-[10px] leading-none font-medium text-ink-muted">
                Manual
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-xs leading-[16px] text-ink-muted">
            {isCurrent ? `Current · ${meta}` : !entry.enabled ? `Hidden · ${meta}` : meta}
          </div>
        </div>
        <div className="flex flex-none items-center gap-0.5">
          <IconButton
            icon={entry.enabled ? 'visibility' : 'visibility-off'}
            label={entry.enabled ? 'Hide step' : 'Show step'}
            tooltip="left"
            disabled={busy}
            onClick={toggle}
          />
          <IconButton
            icon="delete"
            label="Delete step"
            tooltip="left"
            disabled={busy}
            onClick={remove}
          />
        </div>
      </div>
    </li>
  )
}

export function HistoryPanel() {
  const workspace = useWorkspaceStore()
  const history = useHistoryStore()
  const doc = useDocumentStore((state) => state.document)
  const [confirmingClear, setConfirmingClear] = useState(false)

  const { entries, activeIndex, replaying, clearing, notice, conflict } = history
  const busy = replaying || clearing || conflict !== null
  const pages = doc.phase === 'ready' ? doc.pages : null
  const pageNumbers = useMemo(() => {
    const map = new Map<string, number>()
    pages?.forEach((page, index) => map.set(page.id, index + 1))
    return map
  }, [pages])

  const orderedEntries = useMemo(
    () => entries.map((entry, index) => ({ entry, index })).reverse(),
    [entries],
  )

  const actions = (
    <PanelActions>
      <IconButton
        icon="revert"
        label="Revert to original"
        tooltip="left"
        disabled={busy || entries.length === 0 || activeIndex === -1}
        onClick={() => void history.revertToOriginal()}
      />
      <IconButton
        icon="delete"
        label="Clear history"
        tooltip="left"
        disabled={busy || entries.length === 0}
        onClick={() => setConfirmingClear(true)}
      />
    </PanelActions>
  )

  return (
    <SidePanel title="History" side="right" onClose={() => workspace.showRight(null)} actions={actions}>
      {confirmingClear && (
        <div className="flex flex-col gap-2 rounded-lg border border-menu-border bg-canvas p-3" role="region" aria-label="Confirm clear history">
          <p className="text-[13px] leading-[18px] text-ink-strong">Clear all edit history? The current document becomes the new baseline.</p>
          <div className="flex items-center justify-end gap-2">
            <Button onClick={() => setConfirmingClear(false)}>Cancel</Button>
            <Button
              look="danger"
              disabled={busy}
              onClick={() => {
                setConfirmingClear(false)
                void history.clearHistory()
              }}
            >
              Clear history
            </Button>
          </div>
        </div>
      )}

      {notice && <Notice role="alert">{notice}</Notice>}

      {entries.length === 0 ? (
        <EmptyState title="No edits yet">
          <p>Every edit you make is saved here so you can toggle, remove, or jump back to any step.</p>
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-2">
          <p
            className={`m-0 min-h-[18px] truncate text-xs leading-[18px] ${replaying ? 'font-medium text-ink-strong' : 'text-ink-muted'}`}
            role={replaying ? 'status' : undefined}
          >
            {replaying ? 'Replaying edit history…' : 'Newest edits on top. Click a step to jump.'}
          </p>
          <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Edit history">
            {orderedEntries.map(({ entry, index }) => (
              <HistoryCard
                key={entry.id}
                entry={entry}
                index={index}
                isCurrent={index === activeIndex}
                isFuture={index > activeIndex}
                busy={busy}
                pageNumbers={pageNumbers}
                onJump={(target) => void history.jumpTo(target)}
                onToggle={(id) => void history.toggleEntry(id)}
                onDelete={(id) => void history.deleteEntry(id)}
              />
            ))}
          </ol>
          <button
            type="button"
            aria-current={activeIndex === -1 ? 'step' : undefined}
            disabled={busy}
            className={`mt-1 flex min-h-[48px] items-center justify-between rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ink-strong disabled:cursor-default ${activeIndex === -1 ? 'border-ink-strong bg-canvas shadow-[inset_3px_0_0_var(--color-ink-strong)]' : 'cursor-pointer border-separator bg-surface hover:border-menu-border hover:bg-canvas/40'}`}
            onClick={() => void history.revertToOriginal()}
          >
            <span className="text-[13px] font-bold text-ink-strong">Original document</span>
            <span className="text-xs text-ink-muted">{activeIndex === -1 ? 'Current' : 'Baseline'}</span>
          </button>
        </div>
      )}
    </SidePanel>
  )
}
