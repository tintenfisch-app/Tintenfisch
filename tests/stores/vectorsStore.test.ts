import { describe, expect, it } from 'vitest'
import type { Request, VectorShape } from '@/types/protocol.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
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

const last = (port: FakeEnginePort): Request => port.requests[port.requests.length - 1]

async function loaded(shapes = [line, box, farRect]) {
  const port = FakeEnginePort.attach()
  useVectorsStore.getState().clear()
  const loading = useVectorsStore.getState().load('3-0')
  await port.answerNext(shapes)
  await loading
  return { port, store: useVectorsStore.getState() }
}

describe('vectorsStore', () => {
  it('selects groups by default, individual paths on forceIndividual, and marquee boxes', async () => {
    const { store } = await loaded()
    store.selectAt('3-0', 50, 41, 1)
    expect(useVectorsStore.getState().selected).toEqual({ pageId: '3-0', indices: [0, 1] })

    store.selectAt('3-0', 25, 41, 1, { forceIndividual: true })
    expect(useVectorsStore.getState().selected).toEqual({ pageId: '3-0', indices: [0] })

    store.selectInBox('3-0', { x: 20, y: 40, width: 290, height: 220, angle: 0 })
    expect(useVectorsStore.getState().selected).toEqual({ pageId: '3-0', indices: [0, 1, 2] })
  })

  it('supports manual grouping, ungrouping, restyling, and cross-page matching deletion', async () => {
    const { port, store } = await loaded()
    store.select({ pageId: '3-0', indices: [0, 2] })
    store.groupSelected()
    store.selectAt('3-0', 270, 220, 1)
    expect(useVectorsStore.getState().selected).toEqual({ pageId: '3-0', indices: [0, 2] })

    store.ungroupSelected()
    store.selectAt('3-0', 270, 220, 1)
    expect(useVectorsStore.getState().selected).toEqual({ pageId: '3-0', indices: [2] })

    const restyling = store.restyleSelected({ lineWidth: 4, strokeColor: [0, 0, 1] })
    expect(last(port)).toMatchObject({ kind: 'restyleVectors', pageId: '3-0', indices: [2], style: { lineWidth: 4, strokeColor: [0, 0, 1] } })
    await port.answerNext({ dirtyPages: ['3-0'] })
    await port.answerNext([line, box, { ...farRect, lineWidth: 4 }])
    await restyling
    expect(useDocumentStore.getState().pageRevisions['3-0']).toBe(1)

    const matching = store.selectAllMatching()
    await port.answerNext([
      { pageId: '3-0', index: 2 },
      { pageId: '4-0', index: 0 },
    ])
    await matching
    expect(useVectorsStore.getState().allMatchingSelected).toBe(true)

    const removing = store.removeSelected()
    expect(last(port)).toMatchObject({
      kind: 'deleteVectors',
      targets: [
        { pageId: '3-0', indices: [2] },
        { pageId: '4-0', indices: [0] },
      ],
    })
    await port.answerNext({ dirtyPages: ['3-0', '4-0'] })
    await port.answerNext([line, box])
    await removing
    expect(useVectorsStore.getState().selected).toBeNull()
  })
})
