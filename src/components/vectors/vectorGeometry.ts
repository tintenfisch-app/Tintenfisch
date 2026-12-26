import type { Highlight, VectorDisplaySegment, VectorShape } from '@/types/protocol.ts'

const LINE_TOLERANCE_MIN = 5

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay)
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

function pointInRect(px: number, py: number, box: Highlight): boolean {
  return px >= box.x && px <= box.x + box.width && py >= box.y && py <= box.y + box.height
}

function orientation(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

function segmentsIntersect(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const o1 = orientation(ax, ay, bx, by, cx, cy)
  const o2 = orientation(ax, ay, bx, by, dx, dy)
  const o3 = orientation(cx, cy, dx, dy, ax, ay)
  const o4 = orientation(cx, cy, dx, dy, bx, by)
  if (o1 * o2 < 0 && o3 * o4 < 0) return true
  const onSeg = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    qx >= Math.min(px, rx) - 1e-6 &&
    qx <= Math.max(px, rx) + 1e-6 &&
    qy >= Math.min(py, ry) - 1e-6 &&
    qy <= Math.max(py, ry) + 1e-6
  if (Math.abs(o1) < 1e-6 && onSeg(ax, ay, cx, cy, bx, by)) return true
  if (Math.abs(o2) < 1e-6 && onSeg(ax, ay, dx, dy, bx, by)) return true
  if (Math.abs(o3) < 1e-6 && onSeg(cx, cy, ax, ay, dx, dy)) return true
  if (Math.abs(o4) < 1e-6 && onSeg(cx, cy, bx, by, dx, dy)) return true
  return false
}

function segmentIntersectsRect(ax: number, ay: number, bx: number, by: number, box: Highlight): boolean {
  if (pointInRect(ax, ay, box) || pointInRect(bx, by, box)) return true
  const x0 = box.x
  const y0 = box.y
  const x1 = box.x + box.width
  const y1 = box.y + box.height
  return (
    segmentsIntersect(ax, ay, bx, by, x0, y0, x1, y0) ||
    segmentsIntersect(ax, ay, bx, by, x1, y0, x1, y1) ||
    segmentsIntersect(ax, ay, bx, by, x1, y1, x0, y1) ||
    segmentsIntersect(ax, ay, bx, by, x0, y1, x0, y0)
  )
}

function flattenSegments(segments: readonly VectorDisplaySegment[]): { points: Array<[number, number]>; closed: boolean }[] {
  const subpaths: { points: Array<[number, number]>; closed: boolean }[] = []
  let current: { points: Array<[number, number]>; closed: boolean } | null = null
  let last: [number, number] = [0, 0]

  for (const segment of segments) {
    switch (segment.kind) {
      case 'moveTo':
        current = { points: [[segment.x, segment.y]], closed: false }
        subpaths.push(current)
        last = [segment.x, segment.y]
        break
      case 'lineTo':
        if (!current) {
          current = { points: [last], closed: false }
          subpaths.push(current)
        }
        current.points.push([segment.x, segment.y])
        last = [segment.x, segment.y]
        break
      case 'cubicTo': {
        if (!current) {
          current = { points: [last], closed: false }
          subpaths.push(current)
        }
        const [x0, y0] = last
        const steps = 10
        for (let step = 1; step <= steps; step++) {
          const t = step / steps
          const u = 1 - t
          const x = u * u * u * x0 + 3 * u * u * t * segment.x1 + 3 * u * t * t * segment.x2 + t * t * t * segment.x
          const y = u * u * u * y0 + 3 * u * u * t * segment.y1 + 3 * u * t * t * segment.y2 + t * t * t * segment.y
          current.points.push([x, y])
        }
        last = [segment.x, segment.y]
        break
      }
      case 'close':
        if (current) {
          current.closed = true
          if (current.points.length > 0) last = current.points[0]
        }
        break
    }
  }
  return subpaths
}

function pointInSubpaths(x: number, y: number, subpaths: { points: Array<[number, number]>; closed: boolean }[], evenOdd: boolean): boolean {
  let winding = 0
  let crossings = 0
  for (const subpath of subpaths) {
    const pts = subpath.points
    if (pts.length < 3) continue
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i]
      const [x2, y2] = pts[(i + 1) % pts.length]
      if (evenOdd) {
        if ((y1 > y) !== (y2 > y)) {
          const xIntersect = x1 + ((y - y1) * (x2 - x1)) / (y2 - y1)
          if (x < xIntersect) crossings++
        }
      } else {
        if (y1 <= y) {
          if (y2 > y && (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1) > 0) winding++
        } else if (y2 <= y && (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1) < 0) {
          winding--
        }
      }
    }
  }
  return evenOdd ? crossings % 2 === 1 : winding !== 0
}

export function hitVector(vector: VectorShape, x: number, y: number, cssScale: number): boolean {
  const tolerance = Math.max(vector.lineWidth / 2, LINE_TOLERANCE_MIN / Math.max(cssScale, 0.1))
  const { frame } = vector
  if (x < frame.x - tolerance || x > frame.x + frame.width + tolerance || y < frame.y - tolerance || y > frame.y + frame.height + tolerance) {
    return false
  }
  const subpaths = flattenSegments(vector.segments)
  if (vector.paint === 'fill' || vector.paint === 'fillStroke') {
    if (pointInSubpaths(x, y, subpaths, vector.evenOdd)) return true
  }
  for (const subpath of subpaths) {
    const pts = subpath.points
    const edgeCount = subpath.closed ? pts.length : pts.length - 1
    for (let i = 0; i < edgeCount; i++) {
      const [ax, ay] = pts[i]
      const [bx, by] = pts[(i + 1) % pts.length]
      if (distToSegment(x, y, ax, ay, bx, by) <= tolerance) return true
    }
  }
  return false
}

export function frameIntersects(frame: Highlight, marquee: Highlight): boolean {
  return (
    frame.x <= marquee.x + marquee.width &&
    frame.x + frame.width >= marquee.x &&
    frame.y <= marquee.y + marquee.height &&
    frame.y + frame.height >= marquee.y
  )
}

/** AutoCAD Window selection (left -> right): entire shape frame must lie inside the box. */
export function vectorEnclosedBy(vector: VectorShape, box: Highlight): boolean {
  const { frame } = vector
  return (
    frame.x >= box.x &&
    frame.y >= box.y &&
    frame.x + frame.width <= box.x + box.width &&
    frame.y + frame.height <= box.y + box.height
  )
}

/** AutoCAD Crossing selection (right -> left): actual path geometry intersects or encloses the box. */
export function vectorCrossesBox(vector: VectorShape, box: Highlight): boolean {
  if (!frameIntersects(vector.frame, box)) return false
  if (vectorEnclosedBy(vector, box)) return true
  const subpaths = flattenSegments(vector.segments)
  for (const subpath of subpaths) {
    const pts = subpath.points
    if (pts.length === 1 && pointInRect(pts[0][0], pts[0][1], box)) return true
    const edgeCount = subpath.closed ? pts.length : pts.length - 1
    for (let i = 0; i < edgeCount; i++) {
      const [ax, ay] = pts[i]
      const [bx, by] = pts[(i + 1) % pts.length]
      if (segmentIntersectsRect(ax, ay, bx, by, box)) return true
    }
  }
  if (vector.paint === 'fill' || vector.paint === 'fillStroke') {
    const corners: Array<[number, number]> = [
      [box.x, box.y],
      [box.x + box.width, box.y],
      [box.x + box.width, box.y + box.height],
      [box.x, box.y + box.height],
    ]
    if (corners.some(([cx, cy]) => pointInSubpaths(cx, cy, subpaths, vector.evenOdd))) return true
  }
  return false
}

export function unionFrames(frames: readonly Highlight[]): Highlight | null {
  if (frames.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const frame of frames) {
    minX = Math.min(minX, frame.x)
    minY = Math.min(minY, frame.y)
    maxX = Math.max(maxX, frame.x + frame.width)
    maxY = Math.max(maxY, frame.y + frame.height)
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY), angle: 0 }
}

const VECTOR_AREA_TIER_FACTOR = 2.5

export function topVectorAt(shapes: readonly VectorShape[], x: number, y: number, cssScale: number): VectorShape | null {
  const hits: VectorShape[] = []
  for (const shape of shapes) {
    if (hitVector(shape, x, y, cssScale)) hits.push(shape)
  }
  if (hits.length <= 1) return hits[0] ?? null
  const areaOf = (shape: VectorShape) => Math.max(1, shape.frame.width) * Math.max(1, shape.frame.height)
  const minArea = Math.min(...hits.map(areaOf))
  const small = hits.filter((shape) => areaOf(shape) <= minArea * VECTOR_AREA_TIER_FACTOR)
  // Smallest elements win over much larger enclosing vector backgrounds/watermarks;
  // comparably sized overlaps keep topmost draw order.
  small.sort((a, b) => b.index - a.index)
  return small[0]
}
