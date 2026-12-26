import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { OrganizeToolbar } from '@/components/pages/OrganizeToolbar.tsx'
import { Thumbnail, type ThumbnailGesture } from '@/components/pages/Thumbnail.tsx'
import { Icon } from '@/components/ui/Icon.tsx'
import { IconButton } from '@/components/ui/IconButton.tsx'
import { SidePanel } from '@/components/ui/SidePanel.tsx'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { usePagesStore } from '@/stores/pagesStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'
import { useViewportStore } from '@/stores/viewportStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'

interface Drag {
  pageIds: string[]
  before: string | null
  targetSectionId: string | null
}

const AUTOSCROLL_EDGE = 68
const AUTOSCROLL_MAX_SPEED = 18

function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  let cursor = element?.parentElement ?? null
  while (cursor) {
    const style = window.getComputedStyle(cursor)
    if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && cursor.scrollHeight > cursor.clientHeight) {
      return cursor
    }
    cursor = cursor.parentElement
  }
  return null
}

export function PagesPanel() {
  const organize = usePagesStore()
  const workspace = useWorkspaceStore()
  const viewport = useViewportStore()
  const document = useDocumentStore((state) => state.document)
  const sections = useSectionsStore((state) => state.sections)
  const moveSection = useSectionsStore((state) => state.moveSection)
  const exportSection = useSectionsStore((state) => state.exportSection)
  const removeSection = useSectionsStore((state) => state.removeSection)
  const toggleCollapse = useSectionsStore((state) => state.toggleCollapse)
  const movePagesAcross = useSectionsStore((state) => state.movePages)
  const { selection } = organize
  const { currentPageId } = viewport
  const [drag, setDrag] = useState<Drag | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const dragPointerY = useRef<number | null>(null)

  useEffect(() => {
    if (!drag) {
      dragPointerY.current = null
      return
    }
    const onWindowDragOver = (event: globalThis.DragEvent) => {
      dragPointerY.current = event.clientY
    }
    window.addEventListener('dragover', onWindowDragOver, { passive: true })

    let rafId = 0
    const step = () => {
      const y = dragPointerY.current
      const scroller = findScrollContainer(bodyRef.current)
      if (y !== null && scroller) {
        const rect = scroller.getBoundingClientRect()
        const topDist = y - rect.top
        const bottomDist = rect.bottom - y
        if (topDist < AUTOSCROLL_EDGE && topDist > -80) {
          const factor = Math.min(1, Math.max(0, (AUTOSCROLL_EDGE - topDist) / AUTOSCROLL_EDGE))
          scroller.scrollTop -= Math.max(2, Math.round(factor * factor * AUTOSCROLL_MAX_SPEED))
        } else if (bottomDist < AUTOSCROLL_EDGE && bottomDist > -80) {
          const factor = Math.min(1, Math.max(0, (AUTOSCROLL_EDGE - bottomDist) / AUTOSCROLL_EDGE))
          scroller.scrollTop += Math.max(2, Math.round(factor * factor * AUTOSCROLL_MAX_SPEED))
        }
      }
      rafId = requestAnimationFrame(step)
    }
    rafId = requestAnimationFrame(step)

    return () => {
      window.removeEventListener('dragover', onWindowDragOver)
      cancelAnimationFrame(rafId)
    }
  }, [drag])

  if (document.phase !== 'ready') return null
  const order = document.pages.map((page) => page.id)
  const isMulti = sections.length >= 2

  function choose(pageId: string, { toggle, range }: ThumbnailGesture) {
    organize.select(pageId, { toggle, range })
    if (!toggle && !range) viewport.focusPage(pageId)
  }

  function startDrag(pageId: string, event: DragEvent) {
    const pageIds = selection.has(pageId) ? selection.inOrder(order) : [pageId]
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', pageIds.join(' '))
    dragPointerY.current = event.clientY
    setDrag({ pageIds, before: null, targetSectionId: null })
  }

  function hover(pageId: string, lowerHalf: boolean, sectionId: string | null) {
    if (!drag) return
    const before = lowerHalf ? (order[order.indexOf(pageId) + 1] ?? null) : pageId
    if (before !== drag.before || sectionId !== drag.targetSectionId) {
      setDrag({ ...drag, before, targetSectionId: sectionId })
    }
  }

  function drop() {
    dragPointerY.current = null
    if (drag) {
      if (isMulti && drag.targetSectionId) {
        void movePagesAcross(drag.pageIds, drag.targetSectionId, drag.before)
      } else {
        void organize.move(drag.pageIds, drag.before)
      }
    }
    setDrag(null)
  }

  function press(event: KeyboardEvent) {
    if ((event.key === 'Delete' || event.key === 'Backspace') && !(event.target instanceof HTMLInputElement)) {
      event.preventDefault()
      event.stopPropagation()
      void organize.deleteSelected()
    }
  }

  return (
    <SidePanel title="Pages" side="right" onClose={() => workspace.showRight(null)} onKeyDown={press}>
      <OrganizeToolbar />
      <div ref={bodyRef}>
        {isMulti ? (
          <div
            className="flex flex-col gap-3 py-2"
            onDragOver={(event) => {
              if (!drag) return
              event.preventDefault()
              dragPointerY.current = event.clientY
            }}
            onDrop={drop}
            onDragEnd={() => {
              dragPointerY.current = null
              setDrag(null)
            }}
          >
            {sections.map((section, secIndex) => {
              const dropAtSectionEnd =
                drag !== null &&
                drag.targetSectionId === section.id &&
                !section.pageIds.includes(drag.before ?? '')
              return (
                <div key={section.id} className="flex flex-col gap-1.5">
                  <div
                    className="group/sec flex items-center gap-1.5 rounded-md border border-separator bg-canvas px-2 py-1"
                    onDragOver={(event) => {
                      if (!drag) return
                      event.preventDefault()
                      dragPointerY.current = event.clientY
                      const firstPage = section.pageIds[0] ?? null
                      if (drag.targetSectionId !== section.id || drag.before !== firstPage) {
                        setDrag({ ...drag, targetSectionId: section.id, before: firstPage })
                      }
                    }}
                  >
                    <button
                      type="button"
                      className="flex size-5 cursor-pointer items-center justify-center rounded text-ink-muted hover:text-ink-strong"
                      aria-label={section.collapsed ? `Expand ${section.name}` : `Collapse ${section.name}`}
                      onClick={() => toggleCollapse(section.id)}
                    >
                      <Icon name={section.collapsed ? 'chevron-right' : 'chevron-down'} className="size-3.5" />
                    </button>
                    <span className="min-w-0 flex-1 truncate text-xs font-bold text-ink-strong" title={section.name}>
                      {section.name}
                    </span>
                    <span className="flex-none text-[10px] text-ink-muted tabular-nums">
                      {section.pageIds.length}p
                    </span>
                    <div className="flex flex-none items-center gap-0 opacity-0 transition-opacity group-hover/sec:opacity-100 focus-within:opacity-100">
                      <IconButton
                        icon="chevron-up"
                        label="Move PDF up"
                        disabled={secIndex === 0}
                        onClick={() => void moveSection(section.id, 'up')}
                      />
                      <IconButton
                        icon="chevron-down"
                        label="Move PDF down"
                        disabled={secIndex >= sections.length - 1}
                        onClick={() => void moveSection(section.id, 'down')}
                      />
                      <IconButton
                        icon="download"
                        label={`Export ${section.name}`}
                        onClick={() => void exportSection(section.id)}
                      />
                      <IconButton
                        icon="delete"
                        label={`Remove ${section.name}`}
                        onClick={() => void removeSection(section.id)}
                      />
                    </div>
                  </div>
                  {!section.collapsed && (
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] justify-items-center gap-x-2 gap-y-4">
                      {section.pageIds.map((pageId, localIndex) => {
                        const globalIndex = document.pages.findIndex((p) => p.id === pageId)
                        if (globalIndex < 0) return null
                        const page = document.pages[globalIndex]
                        return (
                          <div key={page.id} title={`${section.name} · p. ${localIndex + 1} of ${section.pageIds.length}`}>
                            <Thumbnail
                              session={document.session}
                              page={page}
                              number={globalIndex + 1}
                              current={page.id === currentPageId}
                              selected={selection.has(page.id)}
                              dropBefore={drag?.before === page.id && drag?.targetSectionId === section.id}
                              onChoose={(gesture) => choose(page.id, gesture)}
                              onDragStart={(event) => startDrag(page.id, event)}
                              onHover={(lowerHalf) => hover(page.id, lowerHalf, section.id)}
                            />
                          </div>
                        )
                      })}
                      {dropAtSectionEnd && <div className="h-[120px] w-[3px] rounded-[2px] bg-selection" />}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        ) : (
          <div
            className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] justify-items-center gap-x-2 gap-y-4 py-2"
            onDragOver={(event) => {
              if (!drag) return
              event.preventDefault()
              dragPointerY.current = event.clientY
            }}
            onDrop={drop}
            onDragEnd={() => {
              dragPointerY.current = null
              setDrag(null)
            }}
          >
            {document.pages.map((page, index) => (
              <Thumbnail
                key={page.id}
                session={document.session}
                page={page}
                number={index + 1}
                current={page.id === currentPageId}
                selected={selection.has(page.id)}
                dropBefore={drag?.before === page.id}
                onChoose={(gesture) => choose(page.id, gesture)}
                onDragStart={(event) => startDrag(page.id, event)}
                onHover={(lowerHalf) => hover(page.id, lowerHalf, null)}
              />
            ))}
            {drag && drag.before === null && <div className="h-[120px] w-[3px] rounded-[2px] bg-selection" />}
          </div>
        )}
      </div>
    </SidePanel>
  )
}
