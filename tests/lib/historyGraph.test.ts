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
})
