import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { hitVector, vectorCrossesBox, vectorEnclosedBy } from '@/components/vectors/vectorGeometry.ts'
import { usePageTextBlocks } from '@/hooks/usePageTextBlocks.ts'
import { TextBlocks } from '@/lib/TextBlocks.ts'
import { engine } from '@/services/EngineClient.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { objectGroupKey, selectionBoundsOnPage, useObjectSelectionStore } from '@/stores/objectSelectionStore.ts'
import { matchKey, useTextMatchStore } from '@/stores/textMatchStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import type { Highlight, TextMatch } from '@/types/protocol.ts'

const DRAG_THRESHOLD_PX = 3

type DragState =
  | { kind: 'pendingMarquee'; startX: number; startY: number; startClientX: number; startClientY: number; additive: boolean }
  | { kind: 'marquee'; startX: number; startY: number; currentX: number; currentY: number; additive: boolean }
  | { kind: 'move'; startX: number; startY: number; dx: number; dy: number }

function rotatedBounds(frame: Highlight): Highlight {
  if (frame.angle === 0) return frame
  const cos = Math.cos(frame.angle)
  const sin = Math.sin(frame.angle)
  const corners = [
    [frame.x, frame.y],
    [frame.x + frame.width * cos, frame.y + frame.width * sin],
    [frame.x - frame.height * sin, frame.y + frame.height * cos],
    [frame.x + frame.width * cos - frame.height * sin, frame.y + frame.width * sin + frame.height * cos],
  ]
  const xs = corners.map(([cx]) => cx)
  const ys = corners.map(([, cy]) => cy)
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  return { x: x0, y: y0, width: Math.max(...xs) - x0, height: Math.max(...ys) - y0, angle: 0 }
}

function boxOverlaps(a: Highlight, b: Highlight): boolean {
  return a.x <= b.x + b.width && a.x + a.width >= b.x && a.y <= b.y + b.height && a.y + a.height >= b.y
}

function boxEncloses(outer: Highlight, inner: Highlight): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height
}

export function ObjectSelectLayer({ pageId, pageWidth, pageHeight, cssScale }: { pageId: string; pageWidth: number; pageHeight: number; cssScale: number }) {
  const tool = useWorkspaceStore((state) => state.tool)
  const revision = useDocumentStore((state) => state.pageRevisions[pageId] ?? 0)
  const loadImages = useImagesStore((state) => state.load)
  const loadVectors = useVectorsStore((state) => state.load)
  const imagesState = useImagesStore()
  const vectorsState = useVectorsStore()
  const pickedBlocks = useTextMatchStore((state) => state.pickedBlocks)
  const filters = useObjectSelectionStore((state) => state.filters)
  const matches = useObjectSelectionStore((state) => state.matches)
  const checkedKeys = useObjectSelectionStore((state) => state.checkedKeys)
  const blocks = usePageTextBlocks(pageId)
  const hostRef = useRef<HTMLDivElement>(null)
  const selectionSeq = useRef(0)
  const [drag, setDrag] = useState<DragState | null>(null)

  const active = tool === 'objects'
  useEffect(() => {
    if (!active) return
    void loadImages(pageId)
    void loadVectors(pageId)
  }, [active, loadImages, loadVectors, pageId, revision])

  if (!active) return null

  const imageFrames = imagesState.pages[pageId] ?? []
  const vectorShapes = vectorsState.pages[pageId] ?? []
  const pageArea = pageWidth * pageHeight
  const pageTextPicked = pickedBlocks.filter((b) => b.pageId === pageId)
  const pageMatches = matches.filter((m) => m.pageId === pageId)
  const checkedSet = new Set(checkedKeys)
  const bounds = selectionBoundsOnPage(pageId)

  const pointOf = (event: PointerEvent<Element>) => {
    const rect = hostRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return { x: (event.clientX - rect.left) / cssScale, y: (event.clientY - rect.top) / cssScale }
  }

  const topVectorAt = (x: number, y: number): number | null => {
    for (let i = vectorShapes.length - 1; i >= 0; i--) {
      if (hitVector(vectorShapes[i], x, y, cssScale)) return vectorShapes[i].index
    }
    return null
  }

  const isInsideSelectedObject = (x: number, y: number): boolean => {
    if (filters.images) {
      const selectedImgs = imagesState.selectedTargets().filter((t) => t.pageId === pageId)
      if (selectedImgs.some((t) => {
        const f = imageFrames[t.index]
        if (!f) return false
        const b = rotatedBounds(f)
        return x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height
      })) {
        return true
      }
    }
    if (filters.text) {
      if (pageTextPicked.some((b) => {
        const r = rotatedBounds(b.frame)
        return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height
      })) {
        return true
      }
    }
    if (filters.shapes) {
      const hitIdx = topVectorAt(x, y)
      if (hitIdx !== null && vectorsState.isSelected(pageId, hitIdx)) return true
    }
    return false
  }

  const toggleTopObjectAt = async (x: number, y: number, additive: boolean, includeBackground: boolean) => {
    const seq = ++selectionSeq.current
    const objStore = useObjectSelectionStore.getState()
    if (!additive) objStore.clearAll()

    // Priority: Text -> Foreground image (or any if Ctrl+Alt) -> SVG
    if (filters.text && TextBlocks.contain(blocks, x, y)) {
      const hit = await engine.request({ kind: 'hitText', pageId, x, y })
      if (seq !== selectionSeq.current) return
      if (hit) {
        const info = await engine.request({ kind: 'paragraphInfo', pageId, line: hit.line })
        if (seq !== selectionSeq.current) return
        const key = matchKey(info)
        const current = useTextMatchStore.getState().pickedBlocks
        const exists = current.some((entry) => matchKey(entry) === key)
        const next = additive
          ? exists ? current.filter((entry) => matchKey(entry) !== key) : [...current, info]
          : [info]
        useTextMatchStore.setState({ pickedBlocks: next })
        return
      }
    }
    if (filters.images) {
      const freshImages = useImagesStore.getState()
      const idx = includeBackground ? freshImages.anyAt(pageId, x, y) : freshImages.foregroundAt(pageId, x, y, pageArea)
      if (idx !== null) {
        if (additive) freshImages.toggleChoice({ pageId, index: idx })
        else freshImages.select({ pageId, index: idx })
        return
      }
    }
    if (filters.shapes) {
      const idx = topVectorAt(x, y)
      if (idx !== null) {
        useVectorsStore.getState().selectAt(pageId, x, y, cssScale, { toggle: additive, forceIndividual: true })
        return
      }
    }
  }

  const selectByMarquee = async (box: Highlight, mode: 'window' | 'crossing', additive: boolean) => {
    const seq = ++selectionSeq.current
    const paragraphs = filters.text ? await engine.request({ kind: 'textParagraphs', pageId }) : []
    if (seq !== selectionSeq.current) return

    if (!additive) useObjectSelectionStore.getState().clearAll()

    if (filters.images) {
      // Bulk marquee includes underlying/background images as well as foreground images.
      useImagesStore.getState().selectInBox(pageId, box, mode, additive, false, pageArea)
    }
    if (filters.shapes) {
      const shapes = useVectorsStore.getState().pages[pageId] ?? []
      const hits: number[] = []
      for (const shape of shapes) {
        const match = mode === 'window' ? vectorEnclosedBy(shape, box) : vectorCrossesBox(shape, box)
        if (match) hits.push(shape.index)
      }
      if (additive) {
        const existing = useVectorsStore.getState().selected[pageId] ?? []
        const merged = [...new Set([...existing, ...hits])]
        useVectorsStore.setState({
          selected: { ...useVectorsStore.getState().selected, [pageId]: merged },
          activePageId: merged.length > 0 ? pageId : useVectorsStore.getState().activePageId,
        })
      } else if (hits.length > 0) {
        useVectorsStore.setState({
          selected: { [pageId]: hits },
          activePageId: pageId,
        })
      }
    }
    if (filters.text) {
      const hitParagraphs = paragraphs.filter((p) => {
        const bounds = rotatedBounds(p.frame)
        return mode === 'window' ? boxEncloses(box, bounds) : boxOverlaps(box, bounds)
      })
      if (hitParagraphs.length > 0) {
        const map = new Map<string, TextMatch>()
        if (additive) {
          for (const existing of useTextMatchStore.getState().pickedBlocks) {
            map.set(matchKey(existing), existing)
          }
        }
        for (const paragraph of hitParagraphs) {
          map.set(matchKey(paragraph), paragraph)
        }
        useTextMatchStore.setState({ pickedBlocks: [...map.values()] })
      }
    }
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const { x, y } = pointOf(event)
    const additive = event.ctrlKey || event.metaKey || event.shiftKey
    event.currentTarget.setPointerCapture(event.pointerId)

    if (!additive && isInsideSelectedObject(x, y)) {
      setDrag({ kind: 'move', startX: x, startY: y, dx: 0, dy: 0 })
      return
    }
    setDrag({
      kind: 'pendingMarquee',
      startX: x,
      startY: y,
      startClientX: event.clientX,
      startClientY: event.clientY,
      additive,
    })
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!drag) return
    const { x, y } = pointOf(event)
    if (drag.kind === 'pendingMarquee') {
      const dist = Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY)
      if (dist >= DRAG_THRESHOLD_PX) {
        setDrag({ kind: 'marquee', startX: drag.startX, startY: drag.startY, currentX: x, currentY: y, additive: drag.additive })
      }
      return
    }
    if (drag.kind === 'marquee') {
      setDrag({ ...drag, currentX: x, currentY: y })
      return
    }
    if (drag.kind === 'move') {
      setDrag({ ...drag, dx: x - drag.startX, dy: y - drag.startY })
    }
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!drag) return
    const finished = drag
    setDrag(null)
    if (finished.kind === 'pendingMarquee') {
      void toggleTopObjectAt(finished.startX, finished.startY, event.ctrlKey || event.metaKey, event.altKey)
      return
    }
    if (finished.kind === 'marquee') {
      const mode: 'window' | 'crossing' = finished.currentX >= finished.startX ? 'window' : 'crossing'
      const box: Highlight = {
        x: Math.min(finished.startX, finished.currentX),
        y: Math.min(finished.startY, finished.currentY),
        width: Math.abs(finished.currentX - finished.startX),
        height: Math.abs(finished.currentY - finished.startY),
        angle: 0,
      }
      void selectByMarquee(box, mode, finished.additive)
      return
    }
    if (finished.kind === 'move' && (Math.abs(finished.dx) > 0.2 || Math.abs(finished.dy) > 0.2)) {
      void useObjectSelectionStore.getState().moveSelected(finished.dx, finished.dy)
    }
  }

  const moveDx = drag?.kind === 'move' ? drag.dx * cssScale : 0
  const moveDy = drag?.kind === 'move' ? drag.dy * cssScale : 0
  const marqueeRect =
    drag?.kind === 'marquee'
      ? {
          left: Math.min(drag.startX, drag.currentX) * cssScale,
          top: Math.min(drag.startY, drag.currentY) * cssScale,
          width: Math.abs(drag.currentX - drag.startX) * cssScale,
          height: Math.abs(drag.currentY - drag.startY) * cssScale,
          crossing: drag.currentX < drag.startX,
        }
      : null

  return (
    <div
      ref={hostRef}
      className="pointer-events-auto absolute inset-0 z-10 cursor-crosshair select-none"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setDrag(null)}
    >
      {/* Selected images on this page */}
      {imageFrames.map((frame, index) => {
        if (!imagesState.isSelected({ pageId, index })) return null
        return (
          <div
            key={`oi-${index}`}
            className="pointer-events-none absolute origin-top-left border-2 border-selection bg-selection/10"
            style={{
              left: `${frame.x * cssScale + moveDx}px`,
              top: `${frame.y * cssScale + moveDy}px`,
              width: `${frame.width * cssScale}px`,
              height: `${frame.height * cssScale}px`,
              transform: frame.angle === 0 ? undefined : `rotate(${frame.angle}rad)`,
            }}
          />
        )
      })}

      {/* Selected vector shapes on this page */}
      <svg className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox={`0 0 ${pageWidth} ${pageHeight}`}>
        {vectorsState.selectedShapesOnPage(pageId).map((shape) => (
          <path
            key={`ov-${shape.index}`}
            d={shape.svgD}
            fill="none"
            stroke="#1473e6"
            strokeWidth={Math.max(1.5 / cssScale, shape.lineWidth + 1 / cssScale)}
            transform={drag?.kind === 'move' ? `translate(${drag.dx} ${drag.dy})` : undefined}
          />
        ))}
      </svg>

      {/* Matched template group preview boxes */}
      {pageMatches.map((group) => {
        const key = objectGroupKey(group)
        const checked = checkedSet.has(key)
        return (
          <div
            key={`og-${key}`}
            className={`pointer-events-none absolute border-2 ${checked ? 'border-primary bg-primary/10' : 'border-dashed border-ink-muted/60 bg-ink-muted/10'}`}
            style={{
              left: `${group.frame.x * cssScale}px`,
              top: `${group.frame.y * cssScale}px`,
              width: `${group.frame.width * cssScale}px`,
              height: `${group.frame.height * cssScale}px`,
            }}
          />
        )
      })}

      {/* Combined selection bounding box */}
      {bounds && (
        <div
          className="pointer-events-none absolute border border-dashed border-selection/80"
          style={{
            left: `${bounds.x * cssScale + moveDx - 2}px`,
            top: `${bounds.y * cssScale + moveDy - 2}px`,
            width: `${bounds.width * cssScale + 4}px`,
            height: `${bounds.height * cssScale + 4}px`,
          }}
        />
      )}

      {/* AutoCAD marquee: L->R Window (solid blue), R->L Crossing (dashed green) */}
      {marqueeRect && (
        <div
          className={`pointer-events-none absolute border ${
            marqueeRect.crossing
              ? 'border-dashed border-emerald-600 bg-emerald-500/15'
              : 'border-solid border-blue-600 bg-blue-500/15'
          }`}
          style={{
            left: `${marqueeRect.left}px`,
            top: `${marqueeRect.top}px`,
            width: `${marqueeRect.width}px`,
            height: `${marqueeRect.height}px`,
          }}
        />
      )}
    </div>
  )
}
