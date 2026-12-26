import { describe, expect, it, vi } from 'vitest'
import type { Request, TextMatch } from '@/types/protocol.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { useViewportStore } from '@/stores/viewportStore.ts'
import { matchKey, syncPatternText, useTextMatchStore } from '@/stores/textMatchStore.ts'
import { FakeEnginePort } from '@tests/fakes/FakeEnginePort.ts'

const footer1: TextMatch = {
  pageId: '3-0',
  lines: [2, 3],
  frame: { x: 36, y: 740, width: 540, height: 24, angle: 0 },
  text: 'Acme Corp | Page 1 of 3',
  ruleCount: 1,
  imageCount: 0,
  bandHeight: 56,
}

const footer2: TextMatch = {
  pageId: '4-0',
  lines: [1],
  frame: { x: 36, y: 740, width: 540, height: 24, angle: 0 },
  text: 'Acme Corp | Page 2 of 3',
  ruleCount: 1,
  imageCount: 0,
  bandHeight: 56,
}

const footer3: TextMatch = {
  pageId: '5-0',
  lines: [1],
  frame: { x: 36, y: 740, width: 540, height: 24, angle: 0 },
  text: 'Acme Corp | Page 3 of 3',
  ruleCount: 1,
  imageCount: 0,
  bandHeight: 56,
}

const last = (port: FakeEnginePort): Request => port.requests[port.requests.length - 1]

async function openParagraph(text = 'Foo') {
  const port = FakeEnginePort.attach()
  useTextMatchStore.getState().clear()
  const editing = useEditingStore.getState()
  editing.setEnabled(true)
  const beginning = editing.begin('3-0', 50, 750)
  await port.answerNext({ line: 2, offset: 0 })
  await port.answerNext({ line: 2, clusters: [...text], start: 0, styles: [] })
  await port.answerNext({ caret: null, frame: footer1.frame, selection: [] })
  await port.answerNext([])
  await beginning
  return port
}

describe('textMatchStore', () => {
  it('finds footer matches, lets the user uncheck one page, and deletes only the checked targets', async () => {
    const port = await openParagraph()
    const store = useTextMatchStore.getState()

    const finding = store.find('footerBand')
    expect(last(port)).toMatchObject({
      kind: 'matchingText',
      pageId: '3-0',
      line: 2,
      mode: 'footerBand',
      options: { marginPt: null, includeRules: true, includeImages: false },
    })
    await port.answerNext([footer1, footer2, footer3])
    await finding

    expect(useTextMatchStore.getState().marginPt).toBe(56)
    expect(useTextMatchStore.getState().selectedKeys).toHaveLength(3)

    store.toggle(matchKey(footer1))
    expect(useTextMatchStore.getState().selectedKeys).toEqual([matchKey(footer2), matchKey(footer3)])

    const deleting = store.deleteSelected()
    await port.answerNext(undefined)
    await vi.waitFor(() => {
      expect(last(port)).toMatchObject({
        kind: 'deleteTextMatches',
        targets: [
          { pageId: '4-0', lines: [1], includeRules: true, includeImages: false, bandHeight: 56 },
          { pageId: '5-0', lines: [1], includeRules: true, includeImages: false, bandHeight: 56 },
        ],
      })
    })
    await port.answerNext({ dirtyPages: ['4-0', '5-0'] })
    await deleting

    expect(useTextMatchStore.getState().matches).toEqual([])
    expect(useTextMatchStore.getState().source).toBeNull()
    expect(useDocumentStore.getState().pageRevisions['4-0']).toBe(1)
    expect(useDocumentStore.getState().pageRevisions['5-0']).toBe(1)
  })

  it('re-runs footer search when adjusting band height and toggling rules/images', async () => {
    const port = await openParagraph()
    const store = useTextMatchStore.getState()

    const first = store.find('footerBand')
    await port.answerNext([footer1])
    await first

    const resizing = store.setMargin(72)
    expect(last(port)).toMatchObject({
      kind: 'matchingText',
      mode: 'footerBand',
      options: { marginPt: 72, includeRules: true, includeImages: false },
    })
    await port.answerNext([{ ...footer1, bandHeight: 72 }])
    await resizing

    const togglingImages = store.setIncludeImages(true)
    expect(last(port)).toMatchObject({
      kind: 'matchingText',
      mode: 'footerBand',
      options: { marginPt: 72, includeRules: true, includeImages: true },
    })
    await port.answerNext([{ ...footer1, bandHeight: 72, imageCount: 1 }])
    await togglingImages
    expect(useTextMatchStore.getState().matches[0].imageCount).toBe(1)

    store.selectNone()
    expect(useTextMatchStore.getState().selectedKeys).toEqual([])
    store.selectAll()
    expect(useTextMatchStore.getState().selectedKeys).toEqual([matchKey(footer1)])
  })

  it('supports Ctrl+click multi-text selection, inline F2 rename, and bulk edit/style', async () => {
    const port = await openParagraph()
    const store = useTextMatchStore.getState()

    // Ctrl+click toggles text box on page 4-0 into pickedBlocks
    const picking = store.toggleBlockAt('4-0', 50, 750)
    await port.answerNext({ line: 1, offset: 0 })
    await port.answerNext(footer2)
    await port.answerNext(undefined)
    await picking
    expect(useTextMatchStore.getState().pickedBlocks).toHaveLength(1)

    // Bulk style sends editTextMatches with only the requested property
    const styling = store.applyStyle({ color: [0.8, 0.1, 0.1] })
    await vi.waitFor(() =>
      expect(last(port)).toMatchObject({
        kind: 'editTextMatches',
        request: {
          targets: [{ pageId: '4-0', lines: [1] }],
          style: { color: [0.8, 0.1, 0.1] },
        },
      }),
    )
    await port.answerNext({ dirtyPages: ['4-0'] })
    await styling

    // VS Code Find & Replace substring with preserveCase -> exactPerTarget
    store.setReplaceOptions({ mode: 'substring', find: 'acme', replaceWith: 'beta', preserveCase: true })
    const replacing = store.applyReplace()
    await vi.waitFor(() =>
      expect(last(port)).toMatchObject({
        kind: 'editTextMatches',
        request: {
          targets: [{ pageId: '4-0', lines: [1], replacementText: 'Beta Corp | Page 2 of 3' }],
          replace: { mode: { kind: 'exactPerTarget' }, anchor: 'left' },
        },
      }),
    )
    await port.answerNext({ dirtyPages: ['4-0'] })
    await replacing
    expect(useTextMatchStore.getState().pickedBlocks).toEqual([])
  })

  it('probes exact then pattern matches, syncs live Edit all with pattern preservation, and jumps between matches', async () => {
    expect(syncPatternText('Page 1 of 29', 'Pg 1/29', 'Page 4 of 29')).toBe('Pg 4/29')
    expect(syncPatternText('Page 1 of 29', 'Footer', 'Page 4 of 29')).toBe('Footer')

    const port = await openParagraph()
    const store = useTextMatchStore.getState()

    // Background probe checks exact (returns 1) then falls back to pattern because text contains digits
    const probing = store.probeMatches('3-0', 2, 'Page 1 of 3')
    expect(last(port)).toMatchObject({ kind: 'matchingText', mode: 'exact', pageId: '3-0', line: 2 })
    await port.answerNext([footer1])
    await vi.waitFor(() => expect(last(port)).toMatchObject({ kind: 'matchingText', mode: 'pattern' }))
    await port.answerNext([footer1, footer2, footer3])
    await probing
    expect(useTextMatchStore.getState().probe?.mode).toBe('pattern')
    expect(useTextMatchStore.getState().probe?.matches).toHaveLength(3)

    // Enter Edit all reuses probe immediately without another matchingText request
    await store.enterLiveSync()
    expect(useTextMatchStore.getState().liveSync?.matches).toHaveLength(3)

    // Match jumper scrolls viewport to next match
    store.jumpToMatch(1)
    expect(useViewportStore.getState().focusRequest?.pageId).toBe('4-0')

    // Commit live sync applies exactPerTarget edits in one atomic command
    store.updateLiveSync({ text: 'Updated', style: { bold: true } })
    const committing = store.commitLiveSync()
    await port.answerNext(undefined)
    await vi.waitFor(() =>
      expect(last(port)).toMatchObject({
        kind: 'editTextMatches',
        request: {
          style: { bold: true },
          targets: [
            { pageId: '3-0', replacementText: 'Updated' },
            { pageId: '4-0', replacementText: 'Updated' },
            { pageId: '5-0', replacementText: 'Updated' },
          ],
        },
      }),
    )
    await port.answerNext({ dirtyPages: ['3-0', '4-0', '5-0'] })
    await committing
    expect(useTextMatchStore.getState().liveSync).toBeNull()
  })

  it('uses rawText, skips live preview on other pages, applies to all on commit, and ignores probes during live sync', async () => {
    vi.useFakeTimers()
    try {
      const text1 = 'Long paragraph line 1\nSecond line of paragraph 1'
      const text2 = 'Long paragraph line 2\nSecond line of paragraph 2'
      const port = await openParagraph(text1)
      const store = useTextMatchStore.getState()
      const longMatch1: TextMatch = {
        ...footer1,
        text: 'Long paragraph preview…',
        rawText: text1,
      }
      const longMatch2: TextMatch = {
        ...footer2,
        text: 'Long paragraph preview…',
        rawText: text2,
      }

      const probing = store.probeMatches('3-0', 2, text1)
      await port.answerNext([longMatch1])
      await vi.waitFor(() => expect(last(port)).toMatchObject({ kind: 'matchingText', mode: 'pattern' }))
      await port.answerNext([longMatch1, longMatch2])
      await probing

      await store.enterLiveSync()
      expect(useTextMatchStore.getState().liveSync?.mode).toBe('pattern')
      expect(useTextMatchStore.getState().liveSync?.matches).toHaveLength(2)

      // Background probe must be ignored while liveSync is active.
      const beforeRequests = port.requests.length
      await store.probeMatches('3-0', 2, 'Changed text')
      expect(port.requests.length).toBe(beforeRequests)

      // Updating liveSync must NOT dispatch previewBulkText to other pages.
      const edited1 = 'Edited paragraph line 1\nSecond line of paragraph 1'
      const edited2 = 'Edited paragraph line 2\nSecond line of paragraph 2'
      store.updateLiveSync({ text: edited1, style: { bold: true } })
      await vi.advanceTimersByTimeAsync(500)
      expect(port.requests.some((request) => request.kind === 'previewBulkText')).toBe(false)
      expect(port.requests.length).toBe(beforeRequests)

      // Commit applies BOTH source and matched targets atomically using rawText.
      const committing = store.commitLiveSync()
      await port.answerNext(undefined)
      await vi.waitFor(() =>
        expect(last(port)).toMatchObject({
          kind: 'editTextMatches',
          request: {
            style: { bold: true },
            targets: [
              { pageId: '3-0', lines: [2, 3], replacementText: edited1 },
              { pageId: '4-0', lines: [1], replacementText: edited2 },
            ],
          },
        }),
      )
      await port.answerNext({ dirtyPages: ['3-0', '4-0'] })
      await committing
      expect(useTextMatchStore.getState().liveSync).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})
