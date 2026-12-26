import { describe, expect, it } from 'vitest'
import type { Request, VectorShape } from '@/types/protocol.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useVectorsStore, vectorMatchKey } from '@/stores/vectorsStore.ts'
import { FakeEnginePort } from '@tests/fakes/FakeEnginePort.ts'

const line: VectorShape = {
  index: 0,
  frame: { x: 20, y: 40, width: 100, height: 2, angle: 0 },
  svgD: 'M20.00 41.00 L120.00 41.00',
  segments: [
    { kind: 'moveTo', x: 20, y: 41 },
    { kind: 'lineTo', x: 120, y: 41 },
  ],
  paint: 'stroke',
  evenOdd: false,
  strokeColor: [0, 0, 0],
  fillColor: null,
  lineWidth: 2,
  dash: [],
  shapeKind: 'line',
  groupId: 1,
  isFormGroup: false,
}

const box: VectorShape = {
  index: 1,
  frame: { x: 30, y: 42, width: 60, height: 40, angle: 0 },
  svgD: 'M30.00 42.00 L90.00 42.00 L90.00 82.00 L30.00 82.00 Z',
  segments: [
    { kind: 'moveTo', x: 30, y: 42 },
    { kind: 'lineTo', x: 90, y: 42 },
    { kind: 'lineTo', x: 90, y: 82 },
    { kind: 'lineTo', x: 30, y: 82 },
    { kind: 'close' },
  ],
  paint: 'fill',
  evenOdd: false,
  strokeColor: null,
  fillColor: [1, 0, 0],
  lineWidth: 1,
  dash: [],
  shapeKind: 'rect',
  groupId: 1,
  isFormGroup: false,
}

const farRect: VectorShape = {
  ...box,
  index: 2,
  frame: { x: 250, y: 200, width: 50, height: 50, angle: 0 },
  segments: [
    { kind: 'moveTo', x: 250, y: 200 },
    { kind: 'lineTo', x: 300, y: 200 },
    { kind: 'lineTo', x: 300, y: 250 },
    { kind: 'lineTo', x: 250, y: 250 },
    { kind: 'close' },
  ],
  groupId: 2,
}

const diagonal: VectorShape = {
  index: 3,
  frame: { x: 100, y: 100, width: 100, height: 100, angle: 0 },
  svgD: 'M100.00 100.00 L200.00 200.00',
  segments: [
    { kind: 'moveTo', x: 100, y: 100 },
    { kind: 'lineTo', x: 200, y: 200 },
  ],
  paint: 'stroke',
  evenOdd: false,
  strokeColor: [0, 0, 0],
  fillColor: null,
  lineWidth: 1,
  dash: [],
  shapeKind: 'line',
  groupId: 3,
  isFormGroup: false,
}

const last = (port: FakeEnginePort): Request => port.requests[port.requests.length - 1]

async function loadedMultiPage() {
  const port = FakeEnginePort.attach()
  useVectorsStore.getState().clear()
  const load1 = useVectorsStore.getState().load('3-0')
  await port.answerNext([line, box, farRect, diagonal])
  await load1
  const load2 = useVectorsStore.getState().load('4-0')
  await port.answerNext([line, { ...farRect, index: 1 }])
  await load2
  return { port, store: useVectorsStore.getState() }
}

describe('vectorsStore', () => {
  it('defaults to Single mode, supports Ctrl+click across pages, and distinguishes Window vs Crossing marquee', async () => {
    const { store } = await loadedMultiPage()
    expect(useVectorsStore.getState().selectMode).toBe('individual')

    // Plain click picks one individual shape
    store.selectAt('3-0', 25, 41, 1)
    expect(useVectorsStore.getState().selected).toEqual({ '3-0': [0] })

    // Ctrl+click adds a different shape on another page without clearing page 3-0
    store.selectAt('4-0', 270, 220, 1, { toggle: true })
    expect(useVectorsStore.getState().selected).toEqual({ '3-0': [0], '4-0': [1] })
    expect(store.selectedCount()).toBe(2)
    expect(store.selectedPageCount()).toBe(2)

    // Ctrl+click on an already-selected shape removes just that one
    store.selectAt('3-0', 25, 41, 1, { toggle: true })
    expect(useVectorsStore.getState().selected).toEqual({ '4-0': [1] })

    // AutoCAD Window marquee (enclosed): only fully enclosed shapes match
    store.selectInBox('3-0', { x: 25, y: 38, width: 70, height: 50, angle: 0 }, 'window')
    expect(useVectorsStore.getState().selected).toEqual({ '3-0': [1] })

    // AutoCAD Crossing marquee: corner box inside diagonal's bbox that does NOT touch the line must NOT select it!
    store.selectInBox('3-0', { x: 105, y: 170, width: 20, height: 20, angle: 0 }, 'crossing')
    expect(useVectorsStore.getState().selected).toEqual({})

    // Crossing marquee touching the diagonal line DOES select it!
    store.selectInBox('3-0', { x: 140, y: 140, width: 20, height: 20, angle: 0 }, 'crossing')
    expect(useVectorsStore.getState().selected).toEqual({ '3-0': [3] })
  })

  it('supports cross-page bulk nudge, restyle, matching popover, and merging matches into selection', async () => {
    const { port, store } = await loadedMultiPage()
    store.selectAt('3-0', 25, 41, 1)
    store.selectAt('4-0', 270, 220, 1, { toggle: true })

    // Cross-page arrow nudge sends multi-page transformVectorsMany
    const nudging = store.nudgeSelected(10, -5)
    expect(last(port)).toMatchObject({
      kind: 'transformVectorsMany',
      targets: [
        { pageId: '3-0', indices: [0] },
        { pageId: '4-0', indices: [1] },
      ],
      matrix: { a: 1, b: 0, c: 0, d: 1, e: 10, f: -5 },
    })
    await port.answerNext({ dirtyPages: ['3-0', '4-0'] })
    await Promise.resolve()
    const reloadReqs = port.requests.slice(-2)
    port.answer({ id: reloadReqs[0].id, ok: true, result: [line, box, farRect, diagonal], revision: '' })
    port.answer({ id: reloadReqs[1].id, ok: true, result: [line, farRect], revision: '' })
    await nudging
    expect(useDocumentStore.getState().pageRevisions['3-0']).toBe(1)
    expect(useDocumentStore.getState().pageRevisions['4-0']).toBe(1)

    // Cross-page bulk restyle sends restyleVectorsMany
    const restyling = store.restyleSelected({ lineWidth: 3 })
    expect(last(port)).toMatchObject({
      kind: 'restyleVectorsMany',
      targets: [
        { pageId: '3-0', indices: [0] },
        { pageId: '4-0', indices: [1] },
      ],
      style: { lineWidth: 3 },
    })
    await port.answerNext({ dirtyPages: ['3-0'] })
    await port.answerNext([line, box, farRect, diagonal])
    await restyling

    // Accurate matching popover -> add checked matches into current selection
    const finding = store.openFindMatching('samePosition')
    expect(last(port)).toMatchObject({
      kind: 'matchingVectorGroups',
      pageId: '4-0',
      indices: [1],
      options: { scope: 'samePosition', strictness: 'exact', positionTolerance: 4, pageIds: null },
    })
    const m1 = { pageId: '3-0', indices: [2], frame: farRect.frame }
    const m2 = { pageId: '4-0', indices: [1], frame: farRect.frame }
    await port.answerNext([m1, m2])
    await finding
    expect(useVectorsStore.getState().checkedMatchKeys).toEqual([vectorMatchKey(m1), vectorMatchKey(m2)])

    store.addCheckedMatchesToSelection()
    expect(useVectorsStore.getState().selected).toEqual({ '3-0': [0, 2], '4-0': [1] })
    expect(useVectorsStore.getState().matchQuery).toBeNull()

    // Delete all selected across both pages in one command
    const removing = store.removeSelected()
    expect(last(port)).toMatchObject({
      kind: 'deleteVectors',
      targets: [
        { pageId: '3-0', indices: [0, 2] },
        { pageId: '4-0', indices: [1] },
      ],
    })
    await port.answerNext({ dirtyPages: ['3-0', '4-0'] })
    await Promise.resolve()
    const delReload = port.requests.slice(-2)
    port.answer({ id: delReload[0].id, ok: true, result: [box, diagonal], revision: '' })
    port.answer({ id: delReload[1].id, ok: true, result: [line], revision: '' })
    await removing
    expect(useVectorsStore.getState().selected).toEqual({})
  })

  it('prefers smaller shapes over a later-drawn enclosing vector watermark and still hits the watermark in gaps', async () => {
    const port = FakeEnginePort.attach()
    useVectorsStore.getState().clear()
    const bigBackdrop: VectorShape = {
      ...box,
      index: 1,
      frame: { x: 10, y: 10, width: 200, height: 150, angle: 0 },
      segments: [
        { kind: 'moveTo', x: 10, y: 10 },
        { kind: 'lineTo', x: 210, y: 10 },
        { kind: 'lineTo', x: 210, y: 160 },
        { kind: 'lineTo', x: 10, y: 160 },
        { kind: 'close' },
      ],
      groupId: 9,
    }
    const loading = useVectorsStore.getState().load('3-0')
    await port.answerNext([{ ...box, index: 0 }, bigBackdrop])
    await loading

    // Click inside the smaller shape selects index 0, NOT the later-drawn backdrop index 1.
    useVectorsStore.getState().selectAt('3-0', 50, 60, 1)
    expect(useVectorsStore.getState().selected).toEqual({ '3-0': [0] })

    // Click in the gap of the backdrop selects the backdrop index 1.
    useVectorsStore.getState().selectAt('3-0', 180, 140, 1)
    expect(useVectorsStore.getState().selected).toEqual({ '3-0': [1] })
  })
})
