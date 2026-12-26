import { describe, expect, it } from 'vitest'
import { TextBlocks } from '@/lib/TextBlocks.ts'

describe('TextBlocks', () => {
  const upright = { x: 50, y: 100, width: 200, height: 30, angle: 0 }
  const turned = { x: 300, y: 100, width: 100, height: 20, angle: Math.PI / 2 }

  it('finds points inside a block and just around its edge', () => {
    expect(TextBlocks.contain([upright], 60, 110)).toBe(true)
    expect(TextBlocks.contain([upright], 251, 131)).toBe(true)
    expect(TextBlocks.contain([upright], 260, 110)).toBe(false)
    expect(TextBlocks.contain([upright], 60, 140)).toBe(false)
  })

  it('follows the angle of turned text', () => {
    expect(TextBlocks.contain([turned], 290, 150)).toBe(true)
    expect(TextBlocks.contain([turned], 350, 110)).toBe(false)
  })

  it('returns the smallest block containing a point', () => {
    const outer = { x: 40, y: 80, width: 300, height: 120, angle: 0 }
    expect(TextBlocks.smallestAt([outer, upright], 60, 110)).toEqual(upright)
    expect(TextBlocks.smallestAt([outer, upright], 300, 150)).toEqual(outer)
    expect(TextBlocks.smallestAt([outer, upright], 10, 10)).toBeNull()
  })
})
