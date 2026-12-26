import { useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { collectSubtreeIds, downloadableAssetOf, type HistoryBranch, type HistoryCategory, type HistoryNode } from '@/lib/historyCodec.ts'
import { branchColor, layoutHistoryGraph, type HistoryGraphRow } from '@/lib/historyGraph.ts'
import { Button } from '@/components/ui/Button.tsx'
import { IconButton } from '@/components/ui/IconButton.tsx'
import { EmptyState, PanelActions, SidePanel } from '@/components/ui/SidePanel.tsx'
import { Notice } from '@/components/ui/Text.tsx'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'

const LANE_WIDTH = 14
const RAIL_PAD = 6
const NODE_ROW_HEIGHT = 68
const BASELINE_ROW_HEIGHT = 54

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

function laneX(lane: number): number {
  return RAIL_PAD + lane * LANE_WIDTH + LANE_WIDTH / 2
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

function GraphRail({ row, height }: { row: HistoryGraphRow; height: number }) {
  const width = Math.max(1, row.laneCount) * LANE_WIDTH + RAIL_PAD * 2
  const mid = height / 2
  const isBaseline = row.node === null
  const nodeStroke = branchColor(row.colorIndex)
  const isHidden = row.node !== null && !row.node.enabled

  const topMergeFrom = new Set(
    row.edges.filter((edge) => edge.half === 'top' && edge.fromLane !== edge.toLane).map((edge) => edge.fromLane),
  )

  return (
    <svg
      className="flex-none select-none"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
    >
      {/* Top-half vertical rails for lanes entering straight from the row above */}
      {row.incomingLanes
        .filter((seg) => !topMergeFrom.has(seg.lane))
        .map((seg) => {
          const x = laneX(seg.lane)
          const stroke = branchColor(seg.colorIndex)
          return (
            <line
              key={`in-${seg.lane}`}
              x1={x}
              y1={0}
              x2={x}
              y2={mid}
              stroke={stroke}
              strokeWidth={seg.lane === 0 && row.isActivePath ? 2.25 : 1.75}
              strokeOpacity={seg.lane === 0 || row.isActivePath ? 0.95 : 0.7}
            />
          )
        })}

      {/* Top-half curved merges entering this node (or the baseline dot) */}
      {row.edges
        .filter((edge) => edge.half === 'top' && edge.fromLane !== edge.toLane)
        .map((edge, index) => {
          const x1 = laneX(edge.fromLane)
          const x2 = laneX(edge.toLane)
          const stroke = branchColor(edge.colorIndex)
          return (
            <path
              key={`top-${index}`}
              d={`M ${x1} 0 C ${x1} ${mid * 0.55}, ${x2} ${mid * 0.45}, ${x2} ${mid}`}
              fill="none"
              stroke={stroke}
              strokeWidth={edge.active ? 2.25 : 1.75}
              strokeOpacity={edge.active ? 0.95 : 0.7}
            />
          )
        })}

      {/* Bottom-half vertical rails for lanes continuing into the row below */}
      {!isBaseline &&
        row.outgoingLanes.map((seg) => {
          const x = laneX(seg.lane)
          const stroke = branchColor(seg.colorIndex)
          return (
            <line
              key={`out-${seg.lane}`}
              x1={x}
              y1={mid}
              x2={x}
              y2={height}
              stroke={stroke}
              strokeWidth={seg.lane === 0 && row.isActivePath ? 2.25 : 1.75}
              strokeOpacity={seg.lane === 0 || row.isActivePath ? 0.95 : 0.7}
            />
          )
        })}

      {/* Bottom-half curved edges from a dropped lane into a kept lane */}
      {!isBaseline &&
        row.edges
          .filter((edge) => edge.half === 'bottom' && edge.fromLane !== edge.toLane)
          .map((edge, index) => {
            const x1 = laneX(edge.fromLane)
            const x2 = laneX(edge.toLane)
            const stroke = branchColor(edge.colorIndex)
            return (
              <path
                key={`bot-${index}`}
                d={`M ${x1} ${mid} C ${x1} ${mid + (height - mid) * 0.55}, ${x2} ${mid + (height - mid) * 0.45}, ${x2} ${height}`}
                fill="none"
                stroke={stroke}
                strokeWidth={edge.active ? 2.25 : 1.75}
                strokeOpacity={edge.active ? 0.95 : 0.7}
              />
            )
          })}

      {/* Node dot */}
      {row.isCurrent ? (
        <>
          <circle cx={laneX(row.lane)} cy={mid} r={6.5} fill="#ffffff" stroke={nodeStroke} strokeWidth={1.5} />
          <circle cx={laneX(row.lane)} cy={mid} r={4} fill={nodeStroke} />
        </>
      ) : isHidden ? (
        <circle cx={laneX(row.lane)} cy={mid} r={4.5} fill="#ffffff" stroke={nodeStroke} strokeWidth={1.5} strokeDasharray="2 1.5" />
      ) : row.isActivePath ? (
        <circle cx={laneX(row.lane)} cy={mid} r={4.25} fill={nodeStroke} />
      ) : (
        <circle cx={laneX(row.lane)} cy={mid} r={4} fill="#ffffff" stroke={nodeStroke} strokeWidth={1.75} />
      )}
    </svg>
  )
}

function BranchChip({
  branch,
  busy,
  onRename,
}: {
  branch: HistoryBranch
  busy: boolean
  onRename: (branchId: string, name: string) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(branch.name)
  const color = branchColor(branch.colorIndex)

  const commit = () => {
    setEditing(false)
    if (draft.trim() && draft.trim() !== branch.name) onRename(branch.id, draft)
    else setDraft(branch.name)
  }

  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
    if (event.key === 'Enter') commit()
    else if (event.key === 'Escape') {
      setDraft(branch.name)
      setEditing(false)
    }
  }

  if (editing) {
    return (
      <input
        type="text"
        value={draft}
        autoFocus
        aria-label="Branch name"
        className="w-24 rounded border border-ink-strong bg-surface px-1 py-0 text-[10px] leading-[15px] font-medium text-ink-strong outline-none"
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={keyDown}
      />
    )
  }

  return (
    <button
      type="button"
      disabled={busy}
      title="Click to rename branch"
      style={{ borderColor: color, color }}
      className="flex-none cursor-pointer rounded border bg-surface px-1.5 py-0 text-[10px] leading-[15px] font-medium hover:bg-canvas disabled:cursor-default"
      onClick={(event) => {
        event.stopPropagation()
        if (!busy) {
          setDraft(branch.name)
          setEditing(true)
        }
      }}
    >
      {branch.name}
    </button>
  )
}

interface HistoryRowViewProps {
  row: HistoryGraphRow
  busy: boolean
  pageNumbers: ReadonlyMap<string, number>
  sectionBadges: ReadonlyMap<string, string>
  onCheckout: (nodeId: string | null) => void
  onToggle: (id: string) => void
  onDeleteRequest: (node: HistoryNode, hasChildren: boolean) => void
  onDownloadAsset: (nodeId: string) => void
  onRenameBranch: (branchId: string, name: string) => void
}

function HistoryRowView({
  row,
  busy,
  pageNumbers,
  sectionBadges,
  onCheckout,
  onToggle,
  onDeleteRequest,
  onDownloadAsset,
  onRenameBranch,
}: HistoryRowViewProps) {
  const { node, isCurrent, isActivePath, branchesAtTip, hasChildren } = row

  if (!node) {
    const baselineStyle = isCurrent
      ? 'border-ink-strong bg-canvas shadow-[inset_3px_0_0_var(--color-ink-strong)]'
      : 'border-separator bg-surface hover:border-menu-border hover:bg-canvas/40'
    return (
      <li className="flex items-stretch">
        <GraphRail row={row} height={BASELINE_ROW_HEIGHT} />
        <button
          type="button"
          aria-current={isCurrent ? 'step' : undefined}
          disabled={busy}
          className={`my-[3px] flex h-[48px] min-w-0 flex-1 items-center justify-between rounded-lg border px-3 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ink-strong disabled:cursor-default ${busy ? '' : 'cursor-pointer'} ${baselineStyle}`}
          onClick={() => onCheckout(null)}
        >
          <span className="truncate text-[13px] font-bold text-ink-strong">Original document</span>
          <span className="flex-none text-xs text-ink-muted">{isCurrent ? 'Current' : 'Baseline'}</span>
        </button>
      </li>
    )
  }

  const pageHint = pageSummary(node.pageIds, pageNumbers)
  const meta = [CATEGORY_LABELS[node.category], pageHint, formatTime(node.timestamp)].filter(Boolean).join(' · ')
  const statusPrefix = isCurrent ? 'Current · ' : !node.enabled ? 'Hidden · ' : ''
  const hasAsset = downloadableAssetOf(node) !== null
  const badgeNames = (node.sectionIds ?? [])
    .map((sid) => sectionBadges.get(sid))
    .filter((name): name is string => Boolean(name))

  const cardStyle = isCurrent
    ? 'border-ink-strong bg-canvas shadow-[inset_3px_0_0_var(--color-ink-strong)]'
    : !isActivePath
      ? 'border-dashed border-menu-border bg-canvas/25 hover:border-ink-muted hover:bg-canvas/55'
      : node.enabled
        ? 'border-separator bg-surface hover:border-menu-border hover:bg-canvas/40'
        : 'border-separator bg-canvas/45 hover:border-menu-border'

  const titleStyle = !node.enabled ? 'text-ink-muted line-through' : !isActivePath ? 'text-ink-muted' : 'text-ink-strong'

  const toggle = (event: MouseEvent) => {
    event.stopPropagation()
    if (!busy) onToggle(node.id)
  }

  const remove = (event: MouseEvent) => {
    event.stopPropagation()
    if (!busy) onDeleteRequest(node, hasChildren)
  }

  const download = (event: MouseEvent) => {
    event.stopPropagation()
    if (!busy) onDownloadAsset(node.id)
  }

  const select = () => {
    if (!busy) onCheckout(node.id)
  }

  return (
    <li className="flex items-stretch">
      <GraphRail row={row} height={NODE_ROW_HEIGHT} />
      <div
        role="button"
        tabIndex={busy ? -1 : 0}
        aria-current={isCurrent ? 'step' : undefined}
        aria-disabled={busy || undefined}
        className={`my-[3px] flex h-[62px] min-w-0 flex-1 items-center gap-1.5 rounded-lg border px-2.5 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ink-strong ${busy ? 'cursor-default' : 'cursor-pointer'} ${cardStyle}`}
        onClick={select}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            select()
          }
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className={`truncate text-[13px] leading-[18px] font-bold ${titleStyle}`}>{node.label}</span>
            {badgeNames.length > 0 && (
              <span
                className="flex-none rounded bg-canvas px-1.5 py-0 text-[10px] leading-[15px] font-medium text-ink-muted"
                title={badgeNames.join(', ')}
              >
                {badgeNames.length === 1 ? badgeNames[0].replace(/\.pdf$/i, '').slice(0, 12) : `${badgeNames.length} PDFs`}
              </span>
            )}
            {node.nonReplayable && (
              <span className="flex-none rounded border border-separator bg-surface px-1 py-0 text-[10px] leading-[15px] font-medium text-ink-muted">
                Manual
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 overflow-hidden">
            {branchesAtTip.map((branch) => (
              <BranchChip key={branch.id} branch={branch} busy={busy} onRename={onRenameBranch} />
            ))}
            <span className="truncate text-xs leading-[16px] text-ink-muted">
              {statusPrefix}
              {meta}
            </span>
          </div>
        </div>
        <div className="flex flex-none items-center gap-0.5">
          {hasAsset && <IconButton icon="download" label="Download asset" tooltip="left" disabled={busy} onClick={download} />}
          <IconButton
            icon={node.enabled ? 'visibility' : 'visibility-off'}
            label={node.enabled ? 'Hide step' : 'Show step'}
            tooltip="left"
            disabled={busy}
            onClick={toggle}
          />
          <IconButton icon="delete" label="Delete step" tooltip="left" disabled={busy} onClick={remove} />
        </div>
      </div>
    </li>
  )
}

export function HistoryPanel() {
  const workspace = useWorkspaceStore()
  const history = useHistoryStore()
  const doc = useDocumentStore((state) => state.document)
  const sections = useSectionsStore((state) => state.sections)
  const [confirmingClear, setConfirmingClear] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<{ node: HistoryNode; subtreeCount: number } | null>(null)
  const [sharedPrompt, setSharedPrompt] = useState<{ action: 'toggle' | 'delete'; node: HistoryNode; sectionId: string } | null>(null)

  const { nodes, branches, headId, fonts, nextBranchNumber, replaying, clearing, notice, conflict, sectionFilter } = history
  const isMulti = sections.length >= 2
  const activeFilter = isMulti && sectionFilter && sections.some((s) => s.id === sectionFilter) ? sectionFilter : null
  const activeSection = activeFilter ? (sections.find((s) => s.id === activeFilter) ?? null) : null
  const busy = replaying || clearing || conflict !== null
  const nodeCount = Object.keys(nodes).length
  const branchCount = Object.keys(branches).length
  const pages = doc.phase === 'ready' ? doc.pages : null

  const pageNumbers = useMemo(() => {
    const map = new Map<string, number>()
    pages?.forEach((page, index) => map.set(page.id, index + 1))
    return map
  }, [pages])

  const sectionBadges = useMemo(() => {
    const map = new Map<string, string>()
    if (isMulti) sections.forEach((s) => map.set(s.id, s.name))
    return map
  }, [isMulti, sections])

  const { rows: allRows } = useMemo(
    () =>
      layoutHistoryGraph({
        version: 2,
        headId,
        branches,
        nodes,
        fonts,
        nextBranchNumber,
      }),
    [headId, branches, nodes, fonts, nextBranchNumber],
  )

  const rows = useMemo(() => {
    if (!activeFilter) return allRows
    const secPages = new Set(activeSection?.pageIds ?? [])
    return allRows.filter((row) => {
      if (!row.node) return true
      const tagged = row.node.sectionIds ?? []
      if (tagged.length > 0) return tagged.includes(activeFilter)
      if (row.node.pageIds.length === 0) return true
      return row.node.pageIds.some((pid) => secPages.has(pid))
    })
  }, [allRows, activeFilter, activeSection])

  const isSharedNode = (node: HistoryNode): boolean => {
    if (!activeFilter) return false
    const tagged = node.sectionIds ?? []
    if (tagged.length > 1) return true
    if (tagged.length === 1) return false
    return node.pageIds.length === 0
  }

  const actions = (
    <PanelActions>
      <IconButton
        icon="revert"
        label={activeSection ? `Revert ${activeSection.name} to original` : 'Revert to original'}
        tooltip="left"
        disabled={busy || nodeCount === 0 || (!activeSection && headId === null)}
        onClick={() =>
          void (activeSection ? history.revertSectionToOriginal(activeSection.id) : history.jumpToOriginal())
        }
      />
      <IconButton
        icon="delete"
        label={activeSection ? `Clear ${activeSection.name} history` : 'Clear history'}
        tooltip="left"
        disabled={busy || nodeCount === 0}
        onClick={() => {
          setPendingDelete(null)
          setSharedPrompt(null)
          setConfirmingClear(true)
        }}
      />
    </PanelActions>
  )

  const handleCheckout = (target: string | null) => {
    if (activeSection) {
      void history.checkoutInSection(target, activeSection.id)
    } else {
      void history.checkout(target)
    }
  }

  const handleToggle = (id: string) => {
    const node = nodes[id]
    if (!node) return
    if (activeFilter && isSharedNode(node)) {
      setConfirmingClear(false)
      setPendingDelete(null)
      setSharedPrompt({ action: 'toggle', node, sectionId: activeFilter })
      return
    }
    void history.toggleNode(id)
  }

  const handleDeleteRequest = (node: HistoryNode, hasChildren: boolean) => {
    if (activeFilter && isSharedNode(node)) {
      setConfirmingClear(false)
      setPendingDelete(null)
      setSharedPrompt({ action: 'delete', node, sectionId: activeFilter })
      return
    }
    if (!hasChildren) {
      void history.deleteNode(node.id)
      return
    }
    setConfirmingClear(false)
    setSharedPrompt(null)
    const subtreeCount = collectSubtreeIds(nodes, node.id).size
    setPendingDelete({ node, subtreeCount })
  }

  return (
    <SidePanel title="History" side="right" onClose={() => workspace.showRight(null)} actions={actions}>
      {isMulti && (
        <div className="mb-2 flex flex-wrap gap-1 border-b border-separator pb-2" role="tablist" aria-label="Filter history by PDF">
          <button
            type="button"
            role="tab"
            aria-selected={activeFilter === null}
            className={`cursor-pointer rounded-md border px-2 py-1 text-xs font-medium ${activeFilter === null ? 'border-ink-strong bg-canvas text-ink-strong' : 'border-separator bg-surface text-ink-muted hover:text-ink-strong'}`}
            onClick={() => history.setSectionFilter(null)}
          >
            All PDFs
          </button>
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              role="tab"
              aria-selected={activeFilter === section.id}
              className={`max-w-[140px] cursor-pointer truncate rounded-md border px-2 py-1 text-xs font-medium ${activeFilter === section.id ? 'border-ink-strong bg-canvas text-ink-strong' : 'border-separator bg-surface text-ink-muted hover:text-ink-strong'}`}
              title={section.name}
              onClick={() => history.setSectionFilter(section.id)}
            >
              {section.name.replace(/\.pdf$/i, '')}
            </button>
          ))}
        </div>
      )}

      {sharedPrompt && (
        <div className="flex flex-col gap-2 rounded-lg border border-menu-border bg-canvas p-3" role="region" aria-label="Shared edit scope">
          <p className="text-[13px] leading-[18px] text-ink-strong">
            <strong className="font-bold">{sharedPrompt.node.label}</strong> affects multiple PDFs. Apply this change to:
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button onClick={() => setSharedPrompt(null)}>Cancel</Button>
            <Button
              disabled={busy}
              onClick={() => {
                const { action, node, sectionId } = sharedPrompt
                setSharedPrompt(null)
                if (action === 'toggle') void history.toggleNodeScoped(node.id, sectionId, 'section')
                else void history.deleteNodeScoped(node.id, sectionId, 'section')
              }}
            >
              This PDF only
            </Button>
            <Button
              look="primary"
              disabled={busy}
              onClick={() => {
                const { action, node, sectionId } = sharedPrompt
                setSharedPrompt(null)
                if (action === 'toggle') void history.toggleNodeScoped(node.id, sectionId, 'all')
                else void history.deleteNodeScoped(node.id, sectionId, 'all')
              }}
            >
              All affected PDFs
            </Button>
          </div>
        </div>
      )}

      {confirmingClear && (
        <div className="flex flex-col gap-2 rounded-lg border border-menu-border bg-canvas p-3" role="region" aria-label="Confirm clear history">
          <p className="text-[13px] leading-[18px] text-ink-strong">
            {activeSection
              ? `Clear edit history for ${activeSection.name}? Its current pages become the new baseline while other PDFs keep their history.`
              : 'Clear all edit history? The current document becomes the new baseline and embedded history is removed from the PDF.'}
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button onClick={() => setConfirmingClear(false)}>Cancel</Button>
            <Button
              look="danger"
              disabled={busy}
              onClick={() => {
                setConfirmingClear(false)
                if (activeSection) void history.clearSectionHistory(activeSection.id)
                else void history.clearHistory()
              }}
            >
              Clear history
            </Button>
          </div>
        </div>
      )}

      {pendingDelete && (
        <div className="flex flex-col gap-2 rounded-lg border border-menu-border bg-canvas p-3" role="region" aria-label="Confirm delete branch or step">
          <p className="text-[13px] leading-[18px] text-ink-strong">
            <strong className="font-bold">{pendingDelete.node.label}</strong> has later edits branching from it ({pendingDelete.subtreeCount} total steps).
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button onClick={() => setPendingDelete(null)}>Cancel</Button>
            <Button
              disabled={busy}
              onClick={() => {
                const id = pendingDelete.node.id
                setPendingDelete(null)
                void history.deleteNode(id)
              }}
            >
              Delete step only
            </Button>
            <Button
              look="danger"
              disabled={busy}
              onClick={() => {
                const id = pendingDelete.node.id
                setPendingDelete(null)
                void history.deleteBranchSubtree(id)
              }}
            >
              Delete branch ({pendingDelete.subtreeCount})
            </Button>
          </div>
        </div>
      )}

      {notice && <Notice role="alert">{notice}</Notice>}

      {nodeCount === 0 ? (
        <EmptyState title="No edits yet">
          <p>Every edit is saved with this PDF. Making changes from an earlier step forks a new branch without losing later edits.</p>
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-1.5">
          <p
            className={`m-0 min-h-[18px] truncate text-xs leading-[18px] ${replaying ? 'font-medium text-ink-strong' : 'text-ink-muted'}`}
            role={replaying ? 'status' : undefined}
          >
            {replaying
              ? 'Replaying edit history…'
              : branchCount > 1
                ? `${branchCount} branches · Edit from any step to fork.`
                : 'Edit from any step to fork a new branch.'}
          </p>
          <ol className="m-0 flex list-none flex-col p-0" aria-label="Edit history tree">
            {rows.map((row) => (
              <HistoryRowView
                key={row.node ? row.node.id : 'baseline'}
                row={row}
                busy={busy}
                pageNumbers={pageNumbers}
                sectionBadges={sectionBadges}
                onCheckout={handleCheckout}
                onToggle={handleToggle}
                onDeleteRequest={handleDeleteRequest}
                onDownloadAsset={(id) => void history.downloadAsset(id)}
                onRenameBranch={(branchId, name) => history.renameBranch(branchId, name)}
              />
            ))}
          </ol>
        </div>
      )}
    </SidePanel>
  )
}
