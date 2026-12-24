import { describe, expect, it, vi } from 'vitest'
import type { Request, TextMatch } from '@/types/protocol.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { matchKey, useTextMatchStore } from '@/stores/textMatchStore.ts'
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

async function openParagraph() {
  const port = FakeEnginePort.attach()
  useTextMatchStore.getState().clear()
  const editing = useEditingStore.getState()
  editing.setEnabled(true)
  const beginning = editing.begin('3-0', 50, 750)
  await port.answerNext({ line: 2, offset: 0 })
  await port.answerNext({ line: 2, clusters: ['F', 'o', 'o'], start: 0, styles: [] })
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
})
