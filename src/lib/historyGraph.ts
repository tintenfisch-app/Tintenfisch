import { pathIdsToNode, type HistoryBranch, type HistoryNode, type StoredHistory } from '@/lib/historyCodec.ts'

export interface GraphLaneSegment {
  lane: number
  colorIndex: number
}

export interface GraphEdge {
  fromLane: number
  toLane: number
  colorIndex: number
  active: boolean
  /** 'top': curves from (fromLane, 0) into (toLane, mid). 'bottom': curves from (fromLane, mid) into (toLane, height). */
  half: 'top' | 'bottom'
}

export interface HistoryGraphRow {
  /** null represents the Original document baseline row at the bottom. */
  node: HistoryNode | null
  lane: number
  colorIndex: number
  isCurrent: boolean
  isActivePath: boolean
  branchesAtTip: HistoryBranch[]
  incomingLanes: GraphLaneSegment[]
  outgoingLanes: GraphLaneSegment[]
  edges: GraphEdge[]
  hasChildren: boolean
  laneCount: number
}

/**
 * Muted editorial branch palette — zero cyan / electric blue.
 * Index 0 is charcoal for the main/active lane.
 */
export const BRANCH_PALETTE = [
  '#2c2c2c', // charcoal (Main)
  '#4d7c6b', // sage
  '#9a6b32', // warm ochre
  '#7b5e7b', // plum
  '#a65a4c', // terracotta
  '#6e6e6e', // slate
] as const

export function branchColor(colorIndex: number): string {
  return BRANCH_PALETTE[Math.abs(colorIndex) % BRANCH_PALETTE.length]
}

/**
 * Computes a deterministic, topologically ordered (newest-first, parent-always-below-child)
 * Git-graph rail layout for the branching history tree, ending with the Original baseline row.
 *
 * Continuity invariants guaranteed for every row i:
 * - Every outgoing lane of row i appears in row i+1's incomingLanes at the same index.
 * - Every incoming lane of row i either continues in outgoingLanes, curves in the top half
 *   into row i's dot (half: 'top'), or curves in the bottom half into a kept lane that is
 *   present in outgoingLanes (half: 'bottom').
 * - No lane ever terminates in mid-air or curves into an empty lane.
 */
export function layoutHistoryGraph(history: StoredHistory): { rows: HistoryGraphRow[]; laneCount: number } {
  const { nodes, branches, headId } = history
  const nodeList = Object.values(nodes)
  if (nodeList.length === 0) {
    return {
      rows: [
        {
          node: null,
          lane: 0,
          colorIndex: 0,
          isCurrent: true,
          isActivePath: true,
          branchesAtTip: [],
          incomingLanes: [],
          outgoingLanes: [],
          edges: [],
          hasChildren: false,
          laneCount: 1,
        },
      ],
      laneCount: 1,
    }
  }

  const activePath = pathIdsToNode(nodes, headId)
  const childCount = new Map<string | null, number>()
  for (const node of nodeList) {
    childCount.set(node.parentId, (childCount.get(node.parentId) ?? 0) + 1)
  }

  const branchById = new Map(Object.entries(branches))
  const branchesAtTipMap = new Map<string, HistoryBranch[]>()
  for (const branch of Object.values(branches)) {
    if (!branch.tipId || !nodes[branch.tipId]) continue
    const list = branchesAtTipMap.get(branch.tipId) ?? []
    list.push(branch)
    branchesAtTipMap.set(branch.tipId, list)
  }

  // Topological order where every child appears before its parent.
  // Among ready nodes (all children already emitted), prefer active-path nodes first,
  // then newest timestamp.
  const remainingChildren = new Map<string, number>()
  for (const node of nodeList) {
    remainingChildren.set(node.id, childCount.get(node.id) ?? 0)
  }

  const ready: HistoryNode[] = nodeList.filter((node) => (remainingChildren.get(node.id) ?? 0) === 0)
  const ordered: HistoryNode[] = []
  while (ready.length > 0) {
    ready.sort((left, right) => {
      const leftActive = activePath.has(left.id) ? 1 : 0
      const rightActive = activePath.has(right.id) ? 1 : 0
      if (leftActive !== rightActive) return rightActive - leftActive
      if (left.timestamp !== right.timestamp) return right.timestamp - left.timestamp
      return right.id.localeCompare(left.id)
    })
    const next = ready.shift()!
    ordered.push(next)
    if (next.parentId && nodes[next.parentId]) {
      const count = (remainingChildren.get(next.parentId) ?? 1) - 1
      remainingChildren.set(next.parentId, count)
      if (count === 0) ready.push(nodes[next.parentId])
    }
  }

  // Each occupied lane slot holds the node id it is heading toward, its stroke color,
  // and whether it belongs to the active path.
  const activeLanes: Array<{ targetId: string | null; colorIndex: number; active: boolean } | null> = []
  let maxLanes = 1
  const rows: HistoryGraphRow[] = []

  const snapshotLanes = (): GraphLaneSegment[] => {
    const out: GraphLaneSegment[] = []
    for (let lane = 0; lane < activeLanes.length; lane++) {
      const slot = activeLanes[lane]
      if (slot) out.push({ lane, colorIndex: slot.colorIndex })
    }
    return out
  }

  const firstFreeLane = (): number => {
    const idx = activeLanes.indexOf(null)
    if (idx !== -1) return idx
    activeLanes.push(null)
    return activeLanes.length - 1
  }

  const trimTrailing = () => {
    while (activeLanes.length > 0 && activeLanes[activeLanes.length - 1] === null) {
      activeLanes.pop()
    }
  }

  for (const node of ordered) {
    const branch = branchById.get(node.branchId)
    const nodeColor = branch ? branch.colorIndex : 0
    const isNodeActive = activePath.has(node.id)
    const incomingLanes = snapshotLanes()
    const edges: GraphEdge[] = []

    // Find all lanes currently heading into this node.
    const matchingLanes: number[] = []
    for (let lane = 0; lane < activeLanes.length; lane++) {
      if (activeLanes[lane]?.targetId === node.id) matchingLanes.push(lane)
    }

    let nodeLane: number
    if (matchingLanes.length > 0) {
      // Keep the leftmost lane so the active/main path naturally stays on lane 0.
      nodeLane = matchingLanes[0]
      for (const extraLane of matchingLanes.slice(1)) {
        const extra = activeLanes[extraLane]!
        // Curve the extra incoming lane into this node's dot in the top half of the row.
        edges.push({
          fromLane: extraLane,
          toLane: nodeLane,
          colorIndex: extra.colorIndex,
          active: extra.active,
          half: 'top',
        })
        activeLanes[extraLane] = null
      }
    } else {
      nodeLane = firstFreeLane()
    }

    const parentIsActive = isNodeActive && (node.parentId === null || activePath.has(node.parentId))

    // Check if another lane is already heading toward the exact same parentId.
    const existingParentLane = activeLanes.findIndex(
      (slot, lane) => lane !== nodeLane && slot?.targetId === node.parentId,
    )

    if (existingParentLane !== -1) {
      const keptLane = Math.min(nodeLane, existingParentLane)
      const droppedLane = Math.max(nodeLane, existingParentLane)
      const droppedSlot =
        droppedLane === nodeLane
          ? { colorIndex: nodeColor, active: parentIsActive }
          : { colorIndex: activeLanes[droppedLane]!.colorIndex, active: activeLanes[droppedLane]!.active }
      const keptSlot =
        keptLane === nodeLane
          ? { colorIndex: nodeColor, active: parentIsActive }
          : { colorIndex: activeLanes[keptLane]!.colorIndex, active: activeLanes[keptLane]!.active }

      // Dropped lane ALWAYS curves from (droppedLane, mid) into (keptLane, height).
      // Kept lane continues straight down in outgoingLanes.
      edges.push({
        fromLane: droppedLane,
        toLane: keptLane,
        colorIndex: droppedSlot.colorIndex,
        active: droppedSlot.active,
        half: 'bottom',
      })

      activeLanes[keptLane] = {
        targetId: node.parentId,
        colorIndex: parentIsActive ? nodeColor : keptSlot.colorIndex,
        active: keptSlot.active || parentIsActive,
      }
      activeLanes[droppedLane] = null
    } else {
      activeLanes[nodeLane] = {
        targetId: node.parentId,
        colorIndex: nodeColor,
        active: parentIsActive,
      }
      edges.push({
        fromLane: nodeLane,
        toLane: nodeLane,
        colorIndex: nodeColor,
        active: parentIsActive,
        half: 'bottom',
      })
    }

    maxLanes = Math.max(maxLanes, activeLanes.length, nodeLane + 1)
    const outgoingLanes = snapshotLanes()
    trimTrailing()

    rows.push({
      node,
      lane: nodeLane,
      colorIndex: nodeColor,
      isCurrent: node.id === headId,
      isActivePath: isNodeActive,
      branchesAtTip: branchesAtTipMap.get(node.id) ?? [],
      incomingLanes,
      outgoingLanes,
      edges,
      hasChildren: (childCount.get(node.id) ?? 0) > 0,
      laneCount: maxLanes,
    })
  }

  // Final Original baseline row at lane 0, collecting all remaining lanes smoothly into (0, mid).
  const baselineIncoming = snapshotLanes()
  const baselineEdges: GraphEdge[] = baselineIncoming.map((seg) => ({
    fromLane: seg.lane,
    toLane: 0,
    colorIndex: seg.colorIndex,
    active: seg.lane === 0,
    half: 'top',
  }))
  rows.push({
    node: null,
    lane: 0,
    colorIndex: 0,
    isCurrent: headId === null,
    isActivePath: true,
    branchesAtTip: [],
    incomingLanes: baselineIncoming,
    outgoingLanes: [],
    edges: baselineEdges,
    hasChildren: (childCount.get(null) ?? 0) > 0,
    laneCount: maxLanes,
  })

  for (const row of rows) {
    row.laneCount = maxLanes
  }
  return { rows, laneCount: maxLanes }
}
