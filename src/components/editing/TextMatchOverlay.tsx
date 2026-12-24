import { matchKey, useTextMatchStore } from '@/stores/textMatchStore.ts'

export function TextMatchOverlay({ pageId, pageHeight, cssScale }: { pageId: string; pageHeight: number; cssScale: number }) {
  const matches = useTextMatchStore((state) => state.matches)
  const selectedKeys = useTextMatchStore((state) => state.selectedKeys)
  const mode = useTextMatchStore((state) => state.mode)
  const marginPt = useTextMatchStore((state) => state.marginPt)
  const source = useTextMatchStore((state) => state.source)

  if (!source) return null
  const pageMatches = matches.filter((match) => match.pageId === pageId)
  const showBandLine = mode === 'footerBand' && marginPt !== null
  const bandTop = showBandLine ? Math.max(0, pageHeight - marginPt) : 0

  if (pageMatches.length === 0 && !showBandLine) return null
  const selected = new Set(selectedKeys)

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
        const { x, y, width, height, angle } = match.frame
        return (
          <div
            key={key}
            className={`absolute origin-top-left border ${checked ? 'border-negative bg-negative/22' : 'border-dashed border-ink-muted/60 bg-ink-muted/10'}`}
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
    </div>
  )
}
