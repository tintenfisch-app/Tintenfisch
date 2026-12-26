import { InlineRenameWidget } from '@/components/editing/InlineRenameWidget.tsx'
import { useEditingStore } from '@/stores/editingStore.ts'
import { matchKey, useTextMatchStore } from '@/stores/textMatchStore.ts'

export function TextMatchOverlay({ pageId, pageHeight, cssScale }: { pageId: string; pageHeight: number; cssScale: number }) {
  const editingActive = useEditingStore((state) => state.active)
  const editingSession = useEditingStore.getState().session()
  const matches = useTextMatchStore((state) => state.matches)
  const selectedKeys = useTextMatchStore((state) => state.selectedKeys)
  const pickedBlocks = useTextMatchStore((state) => state.pickedBlocks)
  const mode = useTextMatchStore((state) => state.mode)
  const marginPt = useTextMatchStore((state) => state.marginPt)
  const source = useTextMatchStore((state) => state.source)
  const renaming = useTextMatchStore((state) => state.renaming)
  const liveSync = useTextMatchStore((state) => state.liveSync)
  const currentMatchIndex = useTextMatchStore((state) => state.currentMatchIndex)

  const pageMatches = source ? matches.filter((match) => match.pageId === pageId) : []
  const pagePicked = pickedBlocks.filter((block) => block.pageId === pageId)
  const pageRenameMatches = renaming ? renaming.matches.filter((match) => match.pageId === pageId) : []
  const showBandLine = source !== null && mode === 'footerBand' && marginPt !== null
  const bandTop = showBandLine ? Math.max(0, pageHeight - marginPt) : 0

  if (pageMatches.length === 0 && pagePicked.length === 0 && pageRenameMatches.length === 0 && !showBandLine && renaming?.pageId !== pageId) {
    return null
  }
  const selected = new Set(selectedKeys)
  const focusedMatch = (liveSync?.matches ?? matches)[currentMatchIndex] ?? null
  const focusedKey = focusedMatch ? matchKey(focusedMatch) : null

  return (
    <div className="pointer-events-none absolute inset-0">
      {showBandLine && (
        <div
          className="absolute inset-x-0 border-t-2 border-dashed border-negative/80 bg-negative/8"
          style={{ top: `${bandTop * cssScale}px`, bottom: 0 }}
        />
      )}
      {pageMatches.map((match) => {
        const key = matchKey(match)
        const checked = selected.has(key)
        const isFocused = key === focusedKey && matches.length > 1
        const { x, y, width, height, angle } = match.frame
        const isActiveParagraph =
          Boolean(editingActive && editingActive.pageId === pageId && editingSession && !editingSession.origin && match.lines.includes(editingSession.line))

        // Never draw a highlight box over the paragraph currently being edited directly.
        if (isActiveParagraph) return null

        return (
          <div
            key={`m-${key}`}
            className={`absolute origin-top-left border ${
              isFocused
                ? 'border-2 border-primary bg-primary/14 ring-2 ring-primary/45'
                : checked
                  ? liveSync
                    ? 'border-primary bg-primary/10'
                    : 'border-negative bg-negative/16'
                  : 'border-dashed border-ink-muted/60 bg-ink-muted/10'
            }`}
            style={{
              left: `${x * cssScale}px`,
              top: `${y * cssScale}px`,
              width: `${width * cssScale}px`,
              height: `${height * cssScale}px`,
              transform: angle === 0 ? '' : `rotate(${angle}rad)`,
            }}
          />
        )
      })}
      {pagePicked.map((block) => {
        const { x, y, width, height, angle } = block.frame
        return (
          <div
            key={`p-${matchKey(block)}`}
            className="absolute origin-top-left border-2 border-selection bg-selection/18"
            style={{
              left: `${x * cssScale}px`,
              top: `${y * cssScale}px`,
              width: `${width * cssScale}px`,
              height: `${height * cssScale}px`,
              transform: angle === 0 ? '' : `rotate(${angle}rad)`,
            }}
          />
        )
      })}
      {pageRenameMatches.map((match) => {
        const { x, y, width, height, angle } = match.frame
        return (
          <div
            key={`r-${matchKey(match)}`}
            className="absolute origin-top-left border border-selection bg-selection/20"
            style={{
              left: `${x * cssScale}px`,
              top: `${y * cssScale}px`,
              width: `${width * cssScale}px`,
              height: `${height * cssScale}px`,
              transform: angle === 0 ? '' : `rotate(${angle}rad)`,
            }}
          />
        )
      })}
      <InlineRenameWidget pageId={pageId} cssScale={cssScale} />
    </div>
  )
}
