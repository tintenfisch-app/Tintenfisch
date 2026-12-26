import { useState } from 'react'
import { IconButton } from '@/components/ui/IconButton.tsx'
import { perSectionPageInfo } from '@/lib/sections.ts'
import type { ReadyDocument } from '@/stores/documentStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'
import { useViewportStore } from '@/stores/viewportStore.ts'

export function PageNavigator({ document }: { document: ReadyDocument }) {
  const { currentPageId, showAtTop } = useViewportStore()
  const sections = useSectionsStore((state) => state.sections)
  const [typed, setTyped] = useState<string | null>(null)
  const index = Math.max(0, document.pages.findIndex((page) => page.id === currentPageId))
  const count = document.pages.length
  const sectionInfo = sections.length >= 2 ? perSectionPageInfo(sections, currentPageId) : null
  const sectionTooltip = sectionInfo
    ? `${sectionInfo.section.name} · p. ${sectionInfo.pageNumber} of ${sectionInfo.pageCount}`
    : undefined

  function show(target: number) {
    const page = document.pages[Math.min(count - 1, Math.max(0, target))]
    if (page) showAtTop(page.id)
  }

  function commit() {
    if (typed?.trim() && Number.isFinite(Number(typed))) show(Number(typed) - 1)
    setTyped(null)
  }

  return (
    <form
      className="mt-auto flex flex-col items-center gap-2 py-2"
      title={sectionTooltip}
      onSubmit={(event) => {
        event.preventDefault()
        commit()
      }}
    >
      <input
        className="size-8 rounded border border-menu-border bg-[#fafafa] p-0 text-center text-ink focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-selection"
        inputMode="numeric"
        aria-label={sectionTooltip ? `Page number, ${count} pages (${sectionTooltip})` : `Page number, ${count} pages`}
        value={typed ?? String(index + 1)}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={commit}
      />
      <span className="text-ink tabular-nums">{count}</span>
      {sectionInfo && (
        <span className="max-w-[44px] truncate text-[10px] leading-tight text-ink-muted tabular-nums" title={sectionTooltip}>
          {sectionInfo.pageNumber}/{sectionInfo.pageCount}
        </span>
      )}
      <IconButton icon="chevron-up" label="Previous page" tooltip="left" disabled={index === 0} onClick={() => show(index - 1)} />
      <IconButton icon="chevron-down" label="Next page" tooltip="left" disabled={index >= count - 1} onClick={() => show(index + 1)} />
    </form>
  )
}
