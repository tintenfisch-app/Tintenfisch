import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react'
import { EditFrame } from '@/components/editing/EditFrame.tsx'
import { EditInput } from '@/components/editing/EditInput.tsx'
import { TextMiniToolbar } from '@/components/editing/TextMiniToolbar.tsx'
import { HighlightBoxes } from '@/components/text/HighlightBoxes.tsx'
import { usePageTextBlocks } from '@/hooks/usePageTextBlocks.ts'
import { TextBlocks } from '@/lib/TextBlocks.ts'
import { useCommentsStore } from '@/stores/commentsStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { useFindStore } from '@/stores/findStore.ts'
import { AREA_TIER_FACTOR, useImagesStore } from '@/stores/imagesStore.ts'
import { useSelectionStore } from '@/stores/selectionStore.ts'
import { useTextMatchStore } from '@/stores/textMatchStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import type { SelectionUnit } from '@/types/protocol.ts'

const FIND_MATCH = 'pointer-events-none bg-[rgb(250_204_21/0.4)]'

const SELECTED = 'pointer-events-none bg-[rgb(20_115_230/0.3)]'

const UNITS: SelectionUnit[] = ['character', 'word', 'paragraph']

export function TextLayer({ pageId, pageWidth, pageHeight, cssScale }: { pageId: string; pageWidth: number; pageHeight: number; cssScale: number }) {
  const { tool, choose } = useWorkspaceStore()
  const selection = useSelectionStore()
  const selected = selection.selection
  const found = useFindStore()
  const editing = useEditingStore()
  const images = useImagesStore()
  const addComment = useCommentsStore((state) => state.add)
  const active = editing.active?.pageId === pageId ? editing.active : null
  const caret = active ? active.caret : undefined
  const typing = editing.typingPage === pageId
  const blocks = usePageTextBlocks(pageId)
  const dragging = useRef<number | null>(null)
  const liveSync = useTextMatchStore((state) => state.liveSync)
  const activeSession = editing.session()

  // Mirror typing and drag offset from the active paragraph into Edit all mode so Apply all updates every match.
  const syncedText = activeSession && !activeSession.origin && activeSession.pageId === pageId && liveSync?.line === activeSession.line ? activeSession.text : null
  const syncedDx = activeSession && !activeSession.origin && activeSession.pageId === pageId && liveSync?.line === activeSession.line ? activeSession.box.dx : 0
  const syncedDy = activeSession && !activeSession.origin && activeSession.pageId === pageId && liveSync?.line === activeSession.line ? activeSession.box.dy : 0
  useEffect(() => {
    if (!liveSync || liveSync.pageId !== pageId || syncedText === null) return
    if (liveSync.currentText !== syncedText || liveSync.offset[0] !== syncedDx || liveSync.offset[1] !== syncedDy) {
      useTextMatchStore.getState().updateLiveSync({ text: syncedText, offset: [syncedDx, syncedDy] })
    }
  }, [liveSync, pageId, syncedDx, syncedDy, syncedText])

  function pointInPoints(event: MouseEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    return { x: (event.clientX - bounds.left) / cssScale, y: (event.clientY - bounds.top) / cssScale }
  }

  function begin(event: MouseEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    const { x, y } = pointInPoints(event)
    if (editing.enabled) {
      event.preventDefault()
      selection.clear()
      if (tool === 'addText') {
        void editing.beginNew(pageId, x, y)
        return
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        const cycled = images.cycleAt(pageId, x, y)
        if (cycled !== null) {
          void editing.commit()
          return
        }
      }
      if (event.ctrlKey || event.metaKey) {
        const bounds = event.currentTarget.getBoundingClientRect()
        const pageArea = (bounds.width * bounds.height) / cssScale ** 2
        if (event.altKey) {
          const anyImg = images.anyAt(pageId, x, y)
          if (anyImg !== null) {
            images.toggleChoice({ pageId, index: anyImg })
            return
          }
        }
        if (TextBlocks.contain(blocks, x, y)) {
          void useTextMatchStore.getState().toggleBlockAt(pageId, x, y)
          return
        }
        const fgImg = images.foregroundAt(pageId, x, y, pageArea)
        if (fgImg !== null) {
          images.toggleChoice({ pageId, index: fgImg })
          return
        }
        return
      }
      const bounds = event.currentTarget.getBoundingClientRect()
      const pageArea = (bounds.width * bounds.height) / cssScale ** 2
      const foreground = images.foregroundAt(pageId, x, y, pageArea)
      const clicks = event.detail
      const textHit = TextBlocks.smallestAt(blocks, x, y)
      const fgFrame = foreground !== null ? images.pages[pageId]?.[foreground] : undefined
      const textBeatsImage =
        textHit !== null &&
        fgFrame !== undefined &&
        fgFrame.width * fgFrame.height >= Math.max(1, textHit.width) * Math.max(1, textHit.height) * AREA_TIER_FACTOR
      if (foreground !== null && !textBeatsImage) {
        void editing.commit()
        images.select({ pageId, index: foreground })
        if (clicks >= 2) void images.focus({ pageId, index: foreground })
        return
      }
      if (active && TextBlocks.contain([active.frame], x, y)) {
        void editing.press(pageId, x, y, clicks, event.shiftKey)
        return
      }
      if (!TextBlocks.contain(blocks, x, y)) {
        void editing.commit()
        const hit = images.anyAt(pageId, x, y)
        images.select(hit === null ? null : { pageId, index: hit })
        if (hit !== null && clicks >= 2) void images.focus({ pageId, index: hit })
        return
      }
      void editing.begin(pageId, x, y).then((opened) => {
        if (!opened) {
          const hit = images.anyAt(pageId, x, y)
          images.select(hit === null ? null : { pageId, index: hit })
          if (hit !== null && clicks >= 2) void images.focus({ pageId, index: hit })
          return
        }
        images.select(null)
        if (clicks >= 2) void editing.press(pageId, x, y, clicks, false)
      })
      return
    }
    if (tool === 'select' && event.detail === 2 && TextBlocks.contain(blocks, x, y)) {
      event.preventDefault()
      selection.clear()
      choose('edit')
      void editing.begin(pageId, x, y)
      return
    }
    void selection.begin(pageId, x, y, UNITS[Math.min(Math.max(event.detail, 1), 3) - 1])
  }

  function press(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !(event.target instanceof Element)) return
    event.target.setPointerCapture(event.pointerId)
    dragging.current = event.pointerId
  }

  function release(event: PointerEvent<HTMLDivElement>) {
    if (dragging.current === event.pointerId) dragging.current = null
  }

  function extend(event: PointerEvent<HTMLDivElement>) {
    if (dragging.current !== event.pointerId || (event.buttons & 1) === 0) return
    const { x, y } = pointInPoints(event)
    if (!editing.enabled) void selection.extend(pageId, x, y)
    else if (active && tool !== 'addText') void editing.dragTo(pageId, x, y)
  }

  async function finish(event: MouseEvent<HTMLDivElement>) {
    if ((tool !== 'highlight' && tool !== 'redactText') || event.button !== 0) return
    const { x, y } = pointInPoints(event)
    await selection.extend(pageId, x, y)
    const chosen = useSelectionStore.getState().selection
    if (chosen?.pageId !== pageId || chosen.text.trim() === '') return
    selection.clear()
    await addComment(pageId, {
      kind: tool === 'highlight' ? 'highlight' : 'redactText',
      anchor: [chosen.anchor.line, chosen.anchor.offset],
      focus: [chosen.focus.line, chosen.focus.offset],
    })
  }

  const current = found.matches[found.current]
  const pageMatches = found.matches.filter((match) => match.pageId === pageId && match !== current)
  return (
    <div className={`absolute inset-0 ${tool === 'addText' ? 'cursor-text' : 'cursor-default'}`} onPointerDown={press} onMouseDown={begin} onPointerMove={extend} onPointerUp={release} onLostPointerCapture={release} onMouseUp={(event) => void finish(event)}>
      <HighlightBoxes boxes={blocks} cssScale={cssScale} className="cursor-text" />
      <HighlightBoxes boxes={pageMatches.flatMap((match) => match.rects)} cssScale={cssScale} className={FIND_MATCH} />
      {current?.pageId === pageId && <HighlightBoxes boxes={current.rects} cssScale={cssScale} className="pointer-events-none bg-[rgb(249_115_22/0.55)]" />}
      {selected?.pageId === pageId && <HighlightBoxes boxes={selected.rects} cssScale={cssScale} className={SELECTED} />}
      {active && <EditFrame frame={active.frame} cssScale={cssScale} />}
      {active && <TextMiniToolbar pageId={pageId} pageWidth={pageWidth} pageHeight={pageHeight} frame={active.frame} cssScale={cssScale} />}
      {active && <HighlightBoxes boxes={active.selection} cssScale={cssScale} className={SELECTED} />}
      {caret && active?.selection.length === 0 && <HighlightBoxes boxes={[caret]} cssScale={cssScale} className="pointer-events-none animate-caret-blink border-l-[1.5px] border-caret" />}
      {typing && <EditInput caret={caret ?? null} cssScale={cssScale} />}
    </div>
  )
}
