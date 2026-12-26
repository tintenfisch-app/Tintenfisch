import { unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { PageLayout } from '@/lib/PageLayout.ts'
import {
  bundleZip,
  createSection,
  disambiguateFilename,
  exportFilename,
  movePagesToSection,
  perSectionPageInfo,
  remapPageIdsDeep,
  reorderSection,
  sectionIdsForPageIds,
  splitCommandForSection,
  syncSectionsWithPages,
} from '@/lib/sections.ts'
import type { PageSummary } from '@/types/protocol.ts'

const page = (id: string, width = 612, height = 792): PageSummary => ({ id, width, height, rotate: 0 })

describe('multi-PDF sections helpers', () => {
  it('disambiguates duplicate filenames case-insensitively', () => {
    expect(disambiguateFilename('report.pdf', [])).toBe('report.pdf')
    expect(disambiguateFilename('report.pdf', ['report.pdf'])).toBe('report (2).pdf')
    expect(disambiguateFilename('REPORT.PDF', ['report.pdf', 'report (2).pdf'])).toBe('REPORT (3).pdf')
    expect(exportFilename('invoice.pdf', '_edited', [])).toBe('invoice_edited.pdf')
    expect(exportFilename('invoice.pdf', '_edited', ['invoice_edited.pdf'])).toBe('invoice_edited (2).pdf')
  })

  it('syncs sections with pages, assigns new pages to neighbor, and drops empty sections', () => {
    const s1 = createSection({ id: 'a', name: 'a.pdf', pageIds: ['1-0', '2-0'] })
    const s2 = createSection({ id: 'b', name: 'b.pdf', pageIds: ['3-0'] })

    // Insert blank page 99-0 right after 2-0 -> joins s1.
    const withNew = syncSectionsWithPages([s1, s2], [page('1-0'), page('2-0'), page('99-0'), page('3-0')])
    expect(withNew.map((s) => ({ id: s.id, pageIds: s.pageIds }))).toEqual([
      { id: 'a', pageIds: ['1-0', '2-0', '99-0'] },
      { id: 'b', pageIds: ['3-0'] },
    ])

    // Delete last page of s2 -> auto-removes s2.
    const afterDelete = syncSectionsWithPages(withNew, [page('1-0'), page('2-0'), page('99-0')])
    expect(afterDelete.map((s) => s.id)).toEqual(['a'])
  })

  it('moves pages across sections and removes source if emptied', () => {
    const s1 = createSection({ id: 'a', name: 'a.pdf', pageIds: ['1-0', '2-0'] })
    const s2 = createSection({ id: 'b', name: 'b.pdf', pageIds: ['3-0'] })

    const moved = movePagesToSection([s1, s2], ['3-0'], 'a', '2-0')
    expect(moved.length).toBe(1)
    expect(moved[0].id).toBe('a')
    expect(moved[0].pageIds).toEqual(['1-0', '3-0', '2-0'])
  })

  it('reorders whole sections and computes per-section page numbers', () => {
    const s1 = createSection({ id: 'a', name: 'a.pdf', pageIds: ['1-0', '2-0'] })
    const s2 = createSection({ id: 'b', name: 'b.pdf', pageIds: ['3-0', '4-0', '5-0'] })

    const info = perSectionPageInfo([s1, s2], '4-0')
    expect(info).toEqual({ section: s2, pageNumber: 2, pageCount: 3 })

    const down = reorderSection([s1, s2], 'a', 'down')
    expect(down?.nextSections.map((s) => s.id)).toEqual(['b', 'a'])
    expect(down?.pageIds).toEqual(['1-0', '2-0'])
    expect(down?.before).toBeNull()

    const up = reorderSection([s1, s2], 'b', 'up')
    expect(up?.nextSections.map((s) => s.id)).toEqual(['b', 'a'])
    expect(up?.before).toBe('1-0')
    expect(reorderSection([s1, s2], 'a', 'up')).toBeNull()
  })

  it('identifies touched sections and splits bulk commands cleanly', () => {
    const s1 = createSection({ id: 'a', name: 'a.pdf', pageIds: ['1-0', '2-0'] })
    const s2 = createSection({ id: 'b', name: 'b.pdf', pageIds: ['3-0', '4-0'] })

    expect(sectionIdsForPageIds([s1, s2], ['2-0', '3-0'])).toEqual(['a', 'b'])
    expect(sectionIdsForPageIds([s1, s2], ['1-0'])).toEqual(['a'])

    const split = splitCommandForSection({ kind: 'rotatePages', pageIds: ['1-0', '3-0'], quarterTurns: 1 }, new Set(['3-0', '4-0']))
    expect(split).toEqual({ kind: 'rotatePages', pageIds: ['3-0'], quarterTurns: 1 })

    const dropped = splitCommandForSection({ kind: 'rotatePages', pageIds: ['1-0'], quarterTurns: 1 }, new Set(['3-0']))
    expect(dropped).toBeNull()

    const themed = splitCommandForSection({ kind: 'removeTheme', pageIds: null }, new Set(['3-0']))
    expect(themed).toEqual({ kind: 'removeTheme', pageIds: ['3-0'] })
  })

  it('remaps pageIds deeply back to original PDF ids', () => {
    const map = new Map([
      ['10-0', '1-0'],
      ['11-0', '2-0'],
    ])
    const remapped = remapPageIdsDeep(
      { kind: 'editTextMatches', request: { targets: [{ pageId: '10-0', lines: [0] }, { pageId: '11-0', lines: [1] }] } },
      map,
    )
    expect(remapped.request.targets.map((t) => t.pageId)).toEqual(['1-0', '2-0'])
  })

  it('bundles multiple PDFs into a valid ZIP with disambiguated names', () => {
    const zipped = bundleZip([
      { name: 'doc.pdf', bytes: new Uint8Array([1, 2, 3]) },
      { name: 'doc.pdf', bytes: new Uint8Array([4, 5, 6]) },
    ])
    const unzipped = unzipSync(zipped)
    expect(Object.keys(unzipped).sort()).toEqual(['doc (2).pdf', 'doc.pdf'])
    expect(unzipped['doc.pdf']).toEqual(new Uint8Array([1, 2, 3]))
    expect(unzipped['doc (2).pdf']).toEqual(new Uint8Array([4, 5, 6]))
  })

  it('lays out PageLayout with dividers above every PDF in multi-PDF mode and hides collapsed pages', () => {
    const pages = [page('1-0'), page('2-0'), page('3-0')]
    const single = new PageLayout(pages, 1)
    expect(single.dividers).toHaveLength(0)
    expect(single.placements).toHaveLength(3)

    const s1 = createSection({ id: 'a', name: 'a.pdf', pageIds: ['1-0', '2-0'] })
    const s2 = { ...createSection({ id: 'b', name: 'b.pdf', pageIds: ['3-0'] }), collapsed: true }
    const multi = new PageLayout(pages, 1, 16, [s1, s2], 44, 40)
    expect(multi.dividers).toHaveLength(2)
    expect(multi.dividers[0].collapsedTop).toBeNull()
    expect(multi.dividers[1].collapsedTop).not.toBeNull()
    expect(multi.placements.map((p) => p.id)).toEqual(['1-0', '2-0'])
    expect(multi.dividers[0].top).toBeLessThan(multi.placements[0].top)
  })
})
