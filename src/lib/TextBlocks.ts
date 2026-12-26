import type { Highlight } from '@/types/protocol.ts'

const REACH = 2

function hitsBlock(block: Highlight, x: number, y: number): boolean {
  const [dx, dy] = [x - block.x, y - block.y]
  const [cos, sin] = [Math.cos(block.angle), Math.sin(block.angle)]
  const along = dx * cos + dy * sin
  const across = -dx * sin + dy * cos
  return along >= -REACH && along <= block.width + REACH && across >= -REACH && across <= block.height + REACH
}

export class TextBlocks {
  static contain(blocks: readonly Highlight[], x: number, y: number): boolean {
    return blocks.some((block) => hitsBlock(block, x, y))
  }

  static smallestAt(blocks: readonly Highlight[], x: number, y: number): Highlight | null {
    let best: Highlight | null = null
    let bestArea = Infinity
    for (const block of blocks) {
      if (!hitsBlock(block, x, y)) continue
      const area = Math.max(0, block.width) * Math.max(0, block.height)
      if (area < bestArea) {
        best = block
        bestArea = area
      }
    }
    return best
  }
}
