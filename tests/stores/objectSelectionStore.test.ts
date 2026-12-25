import { describe, expect, it } from 'vitest'
import type { Request, TextMatch } from '@/types/protocol.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useFontStore } from '@/stores/fontStore.ts'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { useObjectSelectionStore } from '@/stores/objectSelectionStore.ts'
import { useTextMatchStore } from '@/stores/textMatchStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
import { FakeEnginePort } from '@tests/fakes/FakeEnginePort.ts'

const textItem: TextMatch = {
  pageId: '3-0',
  lines: [2],
  frame: { x: 70, y: 740, width: 100, height: 12, angle: 0 },
  text: 'Footer Co',
  ruleCount: 0,
  imageCount: 0,
  bandHeight: null,
}

const last = (port: FakeEnginePort): Request => port.requests[port.requests.length - 1]

describe('objectSelectionStore', () => {
  it('coordinates mixed selection, moves and deletes atomically, and runs mixed template matching', async () => {
    const port = FakeEnginePort.attach()
    useObjectSelectionStore.getState().clearAll()

    useImagesStore.setState({ selected: { pageId: '3-0', index: 0 }, selectedMany: [], pages: { '3-0': [{ x: 40, y: 740, width: 20, height: 20, angle: 0 }] } })
    useTextMatchStore.setState({ pickedBlocks: [textItem] })
    useVectorsStore.setState({ selected: { '3-0': [0] }, activePageId: '3-0' })

    const store = useObjectSelectionStore.getState()
    expect(store.counts()).toEqual({ images: 1, text: 1, vectors: 1, total: 3 })
    expect(store.hasMixedSelection()).toBe(true)

    // Move all 3 together in one moveObjects command
    const moving = store.moveSelected(10, -5)
    expect(last(port)).toMatchObject({
      kind: 'moveObjects',
      dx: 10,
      dy: -5,
      selection: {
        images: [{ pageId: '3-0', index: 0 }],
        text: [{ pageId: '3-0', lines: [2] }],
        vectors: [{ pageId: '3-0', indices: [0] }],
      },
    })
    await port.answerNext({ dirtyPages: ['3-0'] })
    await Promise.resolve()
    port.answer({ id: port.requests[port.requests.length - 1].id, ok: true, result: [{ x: 50, y: 735, width: 20, height: 20, angle: 0 }], revision: '' })
    await moving
    expect(useTextMatchStore.getState().pickedBlocks[0].frame.x).toBe(80)

    // Mixed template matching across pages
    const finding = store.openFindMatching('samePosition')
    expect(last(port)).toMatchObject({ kind: 'matchingObjectGroups', pageId: '3-0' })
    await port.answerNext([
      { pageId: '3-0', images: [0], textLines: [[2]], vectors: [0], frame: { x: 40, y: 740, width: 130, height: 20, angle: 0 } },
      { pageId: '4-0', images: [0], textLines: [[1]], vectors: [0], frame: { x: 40, y: 740, width: 130, height: 20, angle: 0 } },
    ])
    await finding
    expect(useObjectSelectionStore.getState().matches).toHaveLength(2)

    // Delete all selected atomically via deleteObjects
    const deleting = store.deleteSelected()
    expect(last(port)).toMatchObject({ kind: 'deleteObjects' })
    await port.answerNext({ dirtyPages: ['3-0'] })
    await Promise.resolve()
    port.answer({ id: port.requests[port.requests.length - 1].id, ok: true, result: [], revision: '' })
    await deleting
    expect(store.counts().total).toBe(0)
  })

  it('selectAllAcrossDocument uses textParagraphs and includes background images', async () => {
    const port = FakeEnginePort.attach()
    useFontStore.setState({ downloads: 'refused' })
    useObjectSelectionStore.getState().clearAll()
    useObjectSelectionStore.setState({ filters: { text: true, images: true, shapes: false } })
    useDocumentStore.setState({
      document: {
        phase: 'ready',
        name: 'doc.pdf',
        session: 2,
        pages: [{ id: '3-0', width: 600, height: 800, rotate: 0 }],
        version: '1.7',
        byteLength: 100,
        objectCount: 10,
        pageCount: 1,
        repaired: false,
        xfa: 'absent',
      },
    })
    useImagesStore.setState({
      pages: {
        '3-0': [
          { x: 0, y: 0, width: 600, height: 800, angle: 0 }, // full-page background image
          { x: 20, y: 20, width: 50, height: 50, angle: 0 },
        ],
      },
    })

    const selecting = useObjectSelectionStore.getState().selectAllAcrossDocument()
    expect(last(port)).toMatchObject({ kind: 'textParagraphs', pageId: '3-0' })
    const overlapping: TextMatch = { ...textItem, lines: [3], text: 'Under' }
    await port.answerNext([textItem, overlapping])
    await selecting

    expect(useImagesStore.getState().selectedTargets()).toHaveLength(2)
    expect(useTextMatchStore.getState().pickedBlocks).toHaveLength(2)
  })
})
