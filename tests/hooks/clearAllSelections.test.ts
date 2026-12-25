import { describe, expect, it } from 'vitest'
import { clearAllSelections } from '@/hooks/useKeyboardShortcuts.ts'
import { useCommentsStore } from '@/stores/commentsStore.ts'
import { useFormsStore } from '@/stores/formsStore.ts'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { useLinksStore } from '@/stores/linksStore.ts'
import { useSelectionStore } from '@/stores/selectionStore.ts'
import { useTextMatchStore } from '@/stores/textMatchStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'

describe('clearAllSelections', () => {
  it('returns false when nothing is selected', () => {
    expect(clearAllSelections()).toBe(false)
  })

  it('clears text matches, picked blocks, live sync, images, vectors, comments, forms, links, and text selection', () => {
    const match = {
      pageId: '3-0',
      lines: [1],
      frame: { x: 10, y: 20, width: 100, height: 12, angle: 0 },
      text: 'Footer',
      ruleCount: 0,
      imageCount: 0,
      bandHeight: null,
    }
    useTextMatchStore.setState({
      source: { pageId: '3-0', line: 1 },
      matches: [match],
      selectedKeys: ['3-0:1'],
      pickedBlocks: [match],
      liveSync: {
        pageId: '3-0',
        line: 1,
        mode: 'exact',
        baseText: 'Footer',
        currentText: 'Changed',
        style: null,
        offset: [0, 0],
        matches: [match],
      },
    })
    useImagesStore.setState({ selected: { pageId: '3-0', index: 0 }, allMatchingSelected: true })
    useVectorsStore.setState({ selected: { '3-0': [0, 1] }, activePageId: '3-0' })
    useCommentsStore.setState({ selected: 'c-1' })
    useFormsStore.setState({ selected: 'f-1' })
    useLinksStore.setState({
      selected: { pageId: '3-0', id: 'l-1' },
      draft: { pageId: '3-0', linkId: null, rect: { x: 0, y: 0, width: 10, height: 10 }, target: null },
    })
    useSelectionStore.setState({
      selection: { pageId: '3-0', unit: 'character', anchor: { line: 0, offset: 0 }, focus: { line: 0, offset: 3 }, rects: [], text: 'abc' },
    })

    expect(clearAllSelections()).toBe(true)

    const textMatch = useTextMatchStore.getState()
    expect(textMatch.source).toBeNull()
    expect(textMatch.matches).toEqual([])
    expect(textMatch.selectedKeys).toEqual([])
    expect(textMatch.pickedBlocks).toEqual([])
    expect(textMatch.liveSync).toBeNull()
    expect(useImagesStore.getState().selected).toBeNull()
    expect(useImagesStore.getState().allMatchingSelected).toBe(false)
    expect(useVectorsStore.getState().selectedCount()).toBe(0)
    expect(useCommentsStore.getState().selected).toBeNull()
    expect(useFormsStore.getState().selected).toBeNull()
    expect(useLinksStore.getState().selected).toBeNull()
    expect(useLinksStore.getState().draft).toBeNull()
    expect(useSelectionStore.getState().selection).toBeNull()
  })
})
