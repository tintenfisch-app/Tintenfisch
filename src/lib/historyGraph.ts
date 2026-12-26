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

  // Assign lanes dynamically as we walk top-to-bottom.
  // Each occupied slot holds the node id that the lane is currently heading toward.
  const activeLanes: Array<{ targetId: string | null; colorIndex: number } | null> = []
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
    const incomingLanes = snapshotLanes()

    // Find all lanes currently targeting this node.
    const matchingLanes: number[] = []
    for (let lane = 0; lane < activeLanes.length; lane++) {
      if (activeLanes[lane]?.targetId === node.id) matchingLanes.push(lane)
    }

    let nodeLane: number
    if (matchingLanes.length > 0) {
      // Keep the leftmost lane as this node's lane (keeps active/main on lane 0).
      nodeLane = matchingLanes[0]
      for (const extraLane of matchingLanes.slice(1)) {
        activeLanes[extraLane] = null
      }
    } else {
      nodeLane = firstFreeLane()
    }

    // Track edges drawn from this node's row downward to parent row (or incoming merges into this node).
    const edges: GraphEdge[] = []
    const isNodeActive = activePath.has(node.id)
    for (const incomingLane of matchingLanes) {
      if (incomingLane !== nodeLane) {
        const slot = incomingLanes.find((seg) => seg.lane === incomingLane)
        edges.push({
          fromLane: incomingLane,
          toLane: nodeLane,
          colorIndex: slot?.colorIndex ?? nodeColor,
          active: false,
        })
      }
    }

    // Advance this lane toward node.parentId (or merge into an existing lane already targeting node.parentId).
    const existingParentLane =
      node.parentId !== null ? activeLanes.findIndex((slot, lane) => lane !== nodeLane && slot?.targetId === node.parentId) : -1

    if (existingParentLane !== -1) {
      const targetLane = Math.min(nodeLane, existingParentLane)
      const droppedLane = Math.max(nodeLane, existingParentLane)
      edges.push({
        fromLane: nodeLane,
        toLane: existingParentLane,
        colorIndex: nodeColor,
        active: isNodeActive && (node.parentId === null || activePath.has(node.parentId)),
      })
      activeLanes[targetLane] = { targetId: node.parentId, colorIndex: activeLanes[targetLane]?.colorIndex ?? nodeColor }
      activeLanes[droppedLane] = null
    } else {
      activeLanes[nodeLane] = { targetId: node.parentId, colorIndex: nodeColor }
      edges.push({
        fromLane: nodeLane,
        toLane: nodeLane,
        colorIndex: nodeColor,
        active: isNodeActive && (node.parentId === null || activePath.has(node.parentId)),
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

  // Final Original baseline row at lane 0, collecting all lanes targeting null.
  const baselineIncoming = snapshotLanes()
  const baselineEdges: GraphEdge[] = baselineIncoming.map((seg) => ({
    fromLane: seg.lane,
    toLane: 0,
    colorIndex: seg.colorIndex,
    active: seg.lane === 0 && (headId === null || activePath.size > 0),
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
