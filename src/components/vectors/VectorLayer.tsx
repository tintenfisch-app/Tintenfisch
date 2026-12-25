import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import { hitVector } from '@/components/vectors/vectorGeometry.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import type { AffineMatrix, Highlight, VectorDisplaySegment, VectorShape } from '@/types/protocol.ts'

const DRAG_THRESHOLD_PX = 3

type DragState =
  | { kind: 'pendingMarquee'; startX: number; startY: number; startClientX: number; startClientY: number; additive: boolean }
  | { kind: 'marquee'; startX: number; startY: number; currentX: number; currentY: number; additive: boolean }
  | { kind: 'move'; startX: number; startY: number; dx: number; dy: number }
  | { kind: 'resize'; corner: 'nw' | 'ne' | 'sw' | 'se'; bounds: Highlight; startX: number; startY: number; matrix: AffineMatrix }
  | { kind: 'endpoint'; shapeIndex: number; segmentIndex: number; segments: VectorDisplaySegment[]; x: number; y: number }

const IDENTITY: AffineMatrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }

function resizeMatrix(bounds: Highlight, corner: 'nw' | 'ne' | 'sw' | 'se', dx: number, dy: number): AffineMatrix {
  const minSize = 4
  const right = bounds.x + bounds.width
  const bottom = bounds.y + bounds.height
  let newX = bounds.x
  let newY = bounds.y
  let newW = bounds.width
  let newH = bounds.height

  if (corner === 'se' || corner === 'ne') newW = Math.max(minSize, bounds.width + dx)
  if (corner === 'sw' || corner === 'nw') {
    newW = Math.max(minSize, bounds.width - dx)
    newX = right - newW
  }
  if (corner === 'se' || corner === 'sw') newH = Math.max(minSize, bounds.height + dy)
  if (corner === 'ne' || corner === 'nw') {
    newH = Math.max(minSize, bounds.height - dy)
    newY = bottom - newH
  }
  const sx = newW / Math.max(bounds.width, 0.001)
  const sy = newH / Math.max(bounds.height, 0.001)
  return { a: sx, b: 0, c: 0, d: sy, e: newX - bounds.x * sx, f: newY - bounds.y * sy }
}

function endpointsOfLine(shape: VectorShape): Array<{ segmentIndex: number; x: number; y: number }> | null {
  if (shape.shapeKind !== 'line') return null
  const pts: Array<{ segmentIndex: number; x: number; y: number }> = []
  shape.segments.forEach((seg, idx) => {
    if (seg.kind === 'moveTo' || seg.kind === 'lineTo') pts.push({ segmentIndex: idx, x: seg.x, y: seg.y })
  })
  return pts.length === 2 ? pts : null
}

function applyPointUpdate(segments: VectorDisplaySegment[], segmentIndex: number, x: number, y: number): VectorDisplaySegment[] {
  return segments.map((seg, idx) => (idx === segmentIndex && (seg.kind === 'moveTo' || seg.kind === 'lineTo') ? { ...seg, x, y } : seg))
}

export function VectorLayer({ pageId, pageWidth, pageHeight, cssScale }: { pageId: string; pageWidth: number; pageHeight: number; cssScale: number }) {
  const tool = useWorkspaceStore((state) => state.tool)
  const revision = useDocumentStore((state) => state.pageRevisions[pageId] ?? 0)
  const load = useVectorsStore((state) => state.load)
  const pages = useVectorsStore((state) => state.pages)
  const selected = useVectorsStore((state) => state.selected)
  const hovered = useVectorsStore((state) => state.hovered)
  const matchQuery = useVectorsStore((state) => state.matchQuery)
  const matches = useVectorsStore((state) => state.matches)
  const checkedMatchKeys = useVectorsStore((state) => state.checkedMatchKeys)
  const store = useVectorsStore()
  const [drag, setDrag] = useState<DragState | null>(null)
  const hostRef = useRef<HTMLDivElement>(null)

  const active = tool === 'shapes'
  useEffect(() => {
    if (active) void load(pageId)
  }, [active, load, pageId, revision])

  if (!active) return null
  const shapes = pages[pageId] ?? []
  const pageSelection = selected[pageId] ?? []
  const selectedShapes = store.selectedShapesOnPage(pageId)
  const bounds = selectedShapes.length > 0 ? store.selectionBoundsOnPage(pageId) : null
  const totalSelected = store.selectedCount()
  const singleLine = totalSelected === 1 && selectedShapes.length === 1 ? selectedShapes[0] : null
  const lineEndpoints = singleLine ? endpointsOfLine(singleLine) : null

  const pointOf = (event: PointerEvent<Element>) => {
    const rect = hostRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return { x: (event.clientX - rect.left) / cssScale, y: (event.clientY - rect.top) / cssScale }
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const { x, y } = pointOf(event)
    const toggle = event.ctrlKey || event.metaKey
    const forceIndividual = event.shiftKey && toggle

    // Check if the user pressed directly on a shape's actual path geometry (never empty bbox space!).
    const hitShape = shapes.findLast((shape) => hitVector(shape, x, y, cssScale))

    // Plain press directly on an already-selected shape starts moving the whole selection.
    if (!toggle && hitShape && pageSelection.includes(hitShape.index)) {
      event.currentTarget.setPointerCapture(event.pointerId)
      setDrag({ kind: 'move', startX: x, startY: y, dx: 0, dy: 0 })
      return
    }

    if (hitShape) {
      store.selectAt(pageId, x, y, cssScale, { toggle, forceIndividual })
      return
    }

    // Pressed on empty canvas: wait until drag passes threshold before showing marquee.
    if (!toggle) store.clearSelection()
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({
      kind: 'pendingMarquee',
      startX: x,
      startY: y,
      startClientX: event.clientX,
      startClientY: event.clientY,
      additive: toggle,
    })
  }

  function handleDoubleClick(event: MouseEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    const rect = hostRef.current?.getBoundingClientRect()
    if (!rect) return
    const x = (event.clientX - rect.left) / cssScale
    const y = (event.clientY - rect.top) / cssScale
    store.selectAt(pageId, x, y, cssScale, { toggle: event.ctrlKey || event.metaKey, forceIndividual: true })
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const { x, y } = pointOf(event)
    if (!drag) {
      const hit = shapes.findLast((shape) => hitVector(shape, x, y, cssScale))
      store.setHovered(hit ? { pageId, index: hit.index } : null)
      return
    }
    if (drag.kind === 'pendingMarquee') {
      const dist = Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY)
      if (dist >= DRAG_THRESHOLD_PX) {
        setDrag({ kind: 'marquee', startX: drag.startX, startY: drag.startY, currentX: x, currentY: y, additive: drag.additive })
      }
    } else if (drag.kind === 'marquee') {
      setDrag({ ...drag, currentX: x, currentY: y })
    } else if (drag.kind === 'move') {
      setDrag({ ...drag, dx: x - drag.startX, dy: y - drag.startY })
    } else if (drag.kind === 'resize') {
      const matrix = resizeMatrix(drag.bounds, drag.corner, x - drag.startX, y - drag.startY)
      setDrag({ ...drag, matrix })
    } else if (drag.kind === 'endpoint') {
      setDrag({ ...drag, x, y })
    }
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!drag) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    const finished = drag
    setDrag(null)

    if (finished.kind === 'marquee') {
      const x = Math.min(finished.startX, finished.currentX)
      const y = Math.min(finished.startY, finished.currentY)
      const width = Math.abs(finished.currentX - finished.startX)
      const height = Math.abs(finished.currentY - finished.startY)
      // AutoCAD rule: Left->Right = Window (blue, enclosed), Right->Left = Crossing (green, touching).
      const mode = finished.currentX >= finished.startX ? 'window' : 'crossing'
      if (width > 2 || height > 2) {
        store.selectInBox(pageId, { x, y, width, height, angle: 0 }, mode, finished.additive)
      }
    } else if (finished.kind === 'move' && (Math.abs(finished.dx) > 0.5 || Math.abs(finished.dy) > 0.5)) {
      void store.transformSelected({ ...IDENTITY, e: finished.dx, f: finished.dy })
    } else if (finished.kind === 'resize') {
      const { a, d, e, f } = finished.matrix
      if (Math.abs(a - 1) > 0.001 || Math.abs(d - 1) > 0.001 || Math.abs(e) > 0.5 || Math.abs(f) > 0.5) {
        void store.transformSelected(finished.matrix)
      }
    } else if (finished.kind === 'endpoint') {
      const updated = applyPointUpdate(finished.segments, finished.segmentIndex, finished.x, finished.y)
      void store.reshapeSelected(pageId, finished.shapeIndex, updated)
    }
  }

  function startResize(corner: 'nw' | 'ne' | 'sw' | 'se') {
    return (event: PointerEvent<SVGRectElement>) => {
      if (event.button !== 0 || !bounds) return
      event.preventDefault()
      event.stopPropagation()
      hostRef.current?.setPointerCapture(event.pointerId)
      const { x, y } = pointOf(event)
      setDrag({ kind: 'resize', corner, bounds, startX: x, startY: y, matrix: IDENTITY })
    }
  }

  function startEndpoint(shape: VectorShape, segmentIndex: number, startX: number, startY: number) {
    return (event: PointerEvent<SVGCircleElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      hostRef.current?.setPointerCapture(event.pointerId)
      setDrag({ kind: 'endpoint', shapeIndex: shape.index, segmentIndex, segments: shape.segments, x: startX, y: startY })
    }
  }

  const previewTransform =
    drag?.kind === 'move'
      ? `translate(${drag.dx} ${drag.dy})`
      : drag?.kind === 'resize'
        ? `matrix(${drag.matrix.a} ${drag.matrix.b} ${drag.matrix.c} ${drag.matrix.d} ${drag.matrix.e} ${drag.matrix.f})`
        : undefined

  const strokeUnit = 1 / Math.max(cssScale, 0.1)
  const hasMatchPreview = matchQuery !== null && matches.length > 0 && checkedMatchKeys.length > 0
  const isCrossing = drag?.kind === 'marquee' && drag.currentX < drag.startX

  return (
    <div
      ref={hostRef}
      className="pointer-events-auto absolute inset-0 cursor-crosshair select-none"
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={() => {
        if (!drag) store.setHovered(null)
      }}
    >
      <svg className="block size-full overflow-visible" viewBox={`0 0 ${pageWidth} ${pageHeight}`}>
        {shapes.map((shape) => {
          const isChosen = pageSelection.includes(shape.index)
          const isMatch = hasMatchPreview && store.isMatchHighlighted(pageId, shape.index)
          const isHovered = hovered?.pageId === pageId && hovered.index === shape.index
          if (!isChosen && !isHovered && !isMatch) return null
          const transform = isChosen ? previewTransform : undefined
          const stroke = isMatch ? 'rgb(220 38 38)' : isChosen ? 'rgb(20 115 230)' : 'rgb(20 115 230 / 0.65)'
          const fill = isMatch ? 'rgb(220 38 38 / 0.18)' : isChosen ? 'rgb(20 115 230 / 0.12)' : 'none'
          return (
            <path
              key={shape.index}
              d={shape.svgD}
              fill={fill}
              stroke={stroke}
              strokeWidth={Math.max(shape.lineWidth, 2 * strokeUnit)}
              strokeDasharray={isChosen || isMatch ? undefined : `${4 * strokeUnit} ${3 * strokeUnit}`}
              transform={transform}
              pointerEvents="none"
            />
          )
        })}

        {drag?.kind === 'endpoint' && (
          <line
            x1={(() => {
              const other = lineEndpoints?.find((pt) => pt.segmentIndex !== drag.segmentIndex)
              return other?.x ?? drag.x
            })()}
            y1={(() => {
              const other = lineEndpoints?.find((pt) => pt.segmentIndex !== drag.segmentIndex)
              return other?.y ?? drag.y
            })()}
            x2={drag.x}
            y2={drag.y}
            stroke="rgb(20 115 230)"
            strokeWidth={2 * strokeUnit}
            strokeDasharray={`${4 * strokeUnit} ${2 * strokeUnit}`}
            pointerEvents="none"
          />
        )}

        {bounds && !lineEndpoints && (
          <g transform={previewTransform}>
            <rect
              x={bounds.x}
              y={bounds.y}
              width={bounds.width}
              height={bounds.height}
              fill="none"
              stroke="rgb(20 115 230)"
              strokeWidth={1.5 * strokeUnit}
              strokeDasharray={`${4 * strokeUnit} ${2 * strokeUnit}`}
              pointerEvents="none"
            />
            {(
              [
                ['nw', bounds.x, bounds.y, 'nwse-resize'],
                ['ne', bounds.x + bounds.width, bounds.y, 'nesw-resize'],
                ['sw', bounds.x, bounds.y + bounds.height, 'nesw-resize'],
                ['se', bounds.x + bounds.width, bounds.y + bounds.height, 'nwse-resize'],
              ] as const
            ).map(([corner, cx, cy, cursor]) => {
              const size = 8 * strokeUnit
              return (
                <rect
                  key={corner}
                  x={cx - size / 2}
                  y={cy - size / 2}
                  width={size}
                  height={size}
                  fill="white"
                  stroke="rgb(20 115 230)"
                  strokeWidth={1.5 * strokeUnit}
                  style={{ cursor, pointerEvents: 'auto' }}
                  onPointerDown={startResize(corner)}
                />
              )
            })}
          </g>
        )}

        {singleLine &&
          lineEndpoints &&
          lineEndpoints.map((pt) => {
            const cx = drag?.kind === 'endpoint' && drag.segmentIndex === pt.segmentIndex ? drag.x : pt.x
            const cy = drag?.kind === 'endpoint' && drag.segmentIndex === pt.segmentIndex ? drag.y : pt.y
            return (
              <circle
                key={pt.segmentIndex}
                cx={cx}
                cy={cy}
                r={5 * strokeUnit}
                fill="white"
                stroke="rgb(20 115 230)"
                strokeWidth={2 * strokeUnit}
                style={{ cursor: 'move', pointerEvents: 'auto' }}
                onPointerDown={startEndpoint(singleLine, pt.segmentIndex, pt.x, pt.y)}
              />
            )
          })}

        {drag?.kind === 'marquee' && (
          <rect
            x={Math.min(drag.startX, drag.currentX)}
            y={Math.min(drag.startY, drag.currentY)}
            width={Math.abs(drag.currentX - drag.startX)}
            height={Math.abs(drag.currentY - drag.startY)}
            fill={isCrossing ? 'rgb(22 163 74 / 0.14)' : 'rgb(20 115 230 / 0.12)'}
            stroke={isCrossing ? 'rgb(22 163 74)' : 'rgb(20 115 230)'}
            strokeWidth={1.25 * strokeUnit}
            strokeDasharray={isCrossing ? `${4 * strokeUnit} ${3 * strokeUnit}` : undefined}
            pointerEvents="none"
          />
        )}
      </svg>
    </div>
  )
}
