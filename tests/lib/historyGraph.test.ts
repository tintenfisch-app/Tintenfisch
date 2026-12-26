import { describe, expect, it } from 'vitest'
import { appendNode, emptyHistory } from '@/lib/historyCodec.ts'
import { BRANCH_PALETTE, layoutHistoryGraph } from '@/lib/historyGraph.ts'

function step(id: string, label: string, timestamp: number) {
  return {
    id,
    label,
    category: 'page' as const,
    timestamp,
    enabled: true,
    pageIds: ['3-0'],
    prelude: [],
    command: { kind: 'rotatePages', pageIds: ['3-0'], quarterTurns: 1 },
    blobHashes: [],
  }
}

describe('historyGraph', () => {
  it('renders only the baseline row for an empty history', () => {
    const { rows, laneCount } = layoutHistoryGraph(emptyHistory())
    expect(laneCount).toBe(1)
    expect(rows).toHaveLength(1)
    expect(rows[0].node).toBeNull()
    expect(rows[0].isCurrent).toBe(true)
  })

  it('keeps a linear history on a single lane with children before parents', () => {
    let h = emptyHistory()
    h = appendNode(h, step('a', 'A', 1)).history
    h = appendNode(h, step('b', 'B', 2)).history
    const { rows, laneCount } = layoutHistoryGraph(h)
    expect(laneCount).toBe(1)
    expect(rows.map((row) => row.node?.id ?? 'baseline')).toEqual(['b', 'a', 'baseline'])
    expect(rows.every((row) => row.lane === 0)).toBe(true)
    expect(rows[0].branchesAtTip.map((branch) => branch.name)).toEqual(['Main'])
  })

  it('places forked and nested branches on distinct lanes with parents always below children', () => {
    let h = emptyHistory()
    h = appendNode(h, step('a', 'A', 1)).history
    h = appendNode(h, step('b', 'B', 2)).history
    h = appendNode({ ...h, headId: 'a' }, step('c', 'C', 3)).history
    h = appendNode({ ...h, headId: 'c' }, step('d', 'D', 4)).history
    h = appendNode({ ...h, headId: 'c' }, step('e', 'E', 5)).history

    const { rows, laneCount } = layoutHistoryGraph(h)
    expect(laneCount).toBeGreaterThanOrEqual(2)
    const indexOf = (id: string) => rows.findIndex((row) => (row.node?.id ?? 'baseline') === id)
    // Every child strictly precedes its parent.
    expect(indexOf('b')).toBeLessThan(indexOf('a'))
    expect(indexOf('c')).toBeLessThan(indexOf('a'))
    expect(indexOf('d')).toBeLessThan(indexOf('c'))
    expect(indexOf('e')).toBeLessThan(indexOf('c'))
    expect(indexOf('a')).toBeLessThan(indexOf('baseline'))
    expect(rows[indexOf('e')].isCurrent).toBe(true)
    expect(rows[indexOf('b')].isActivePath).toBe(false)
    expect(rows[indexOf('c')].isActivePath).toBe(true)
  })

  it('uses only muted editorial colors with no electric cyan/blue', () => {
    expect(BRANCH_PALETTE[0]).toBe('#2c2c2c')
    for (const color of BRANCH_PALETTE) {
      expect(color.toLowerCase()).not.toBe('#1473e6')
      expect(color.toLowerCase()).not.toBe('#0072ee')
    }
  })

  it('never leaves dangling edges or disconnected lanes when an active lane merges with a sibling lane', () => {
    // Reproduces the screenshot topology: multiple branches forked from an interior node
    // and from an earlier ancestor, where a node on lane 0 shares parentId with a branch on lane 1.
    let h = emptyHistory()
    h = appendNode(h, step('r1', 'R1', 1)).history
    h = appendNode(h, step('r2', 'R2', 2)).history
    h = appendNode(h, step('r3', 'R3', 3)).history
    h = appendNode(h, step('r4', 'R4', 4)).history
    // Fork branch 2 off r3
    h = appendNode({ ...h, headId: 'r3' }, step('b2a', 'B2A', 5)).history
    h = appendNode(h, step('b2b', 'B2B', 6)).history
    // Fork branch 3 off r4
    h = appendNode({ ...h, headId: 'r4' }, step('b3a', 'B3A', 7)).history
    // Fork branch 4 off r4 with 3 nodes
    h = appendNode({ ...h, headId: 'r4' }, step('b4a', 'B4A', 8)).history
    h = appendNode(h, step('b4b', 'B4B', 9)).history
    h = appendNode(h, step('b4c', 'B4C', 10)).history
    // Checkout r4 (lane 0 meets sibling green lane 1 targeting r3!)
    h = { ...h, headId: 'r4' }

    const { rows } = layoutHistoryGraph(h)
    for (let i = 0; i < rows.length - 1; i++) {
      const row = rows[i]
      const next = rows[i + 1]
      const outSet = new Set(row.outgoingLanes.map((s) => s.lane))
      const nextInSet = new Set(next.incomingLanes.map((s) => s.lane))
      // Every outgoing lane MUST connect to an incoming lane in the next row.
      for (const lane of outSet) {
        expect(nextInSet.has(lane)).toBe(true)
      }
      // Every bottom curve MUST land on a lane that actually continues in outgoingLanes.
      for (const edge of row.edges.filter((e) => e.half === 'bottom')) {
        expect(outSet.has(edge.toLane)).toBe(true)
      }
      // Every incoming lane MUST either continue in outgoingLanes, merge in top half into row.lane,
      // or merge in bottom half into a kept lane in outgoingLanes.
      for (const seg of row.incomingLanes) {
        const continues = outSet.has(seg.lane)
        const mergesTop = row.edges.some((e) => e.half === 'top' && e.fromLane === seg.lane && e.toLane === row.lane)
        const mergesBottom = row.edges.some((e) => e.half === 'bottom' && e.fromLane === seg.lane && outSet.has(e.toLane))
        expect(continues || mergesTop || mergesBottom).toBe(true)
      }
    }
  })
})
