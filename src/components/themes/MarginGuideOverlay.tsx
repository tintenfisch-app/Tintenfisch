import { useThemesStore } from '@/stores/themesStore.ts'

export interface MarginGuideOverlayProps {
  pageId: string
  pageWidth: number
  pageHeight: number
  cssScale: number
}

/** Editor-only safe-margin guide overlay. Never exported or printed. */
export function MarginGuideOverlay({ pageId, pageWidth, pageHeight, cssScale }: MarginGuideOverlayProps) {
  const showMarginGuides = useThemesStore((s) => s.showMarginGuides)
  const margins = useThemesStore((s) => s.marginsForPage(pageId))
  if (!showMarginGuides || !margins) return null

  const left = margins.left * cssScale
  const top = margins.top * cssScale
  const width = Math.max(0, (pageWidth - margins.left - margins.right) * cssScale)
  const height = Math.max(0, (pageHeight - margins.top - margins.bottom) * cssScale)

  return (
    <div
      className="pointer-events-none absolute inset-0"
      aria-hidden="true"
    >
      <div
        className="absolute border border-dashed border-sky-500/70"
        style={{ left, top, width, height }}
      />
    </div>
  )
}
