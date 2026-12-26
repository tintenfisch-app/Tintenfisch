import { describe, expect, it } from 'vitest'
import type { Request } from '@/types/protocol.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { FakeEnginePort } from '@tests/fakes/FakeEnginePort.ts'

const photo = { x: 40, y: 100, width: 80, height: 60, angle: 0 }
const turned = { x: 300, y: 50, width: 40, height: 20, angle: Math.PI / 2 }
const background = { x: 0, y: 0, width: 400, height: 400, angle: 0 }

function createStore() {
  const port = FakeEnginePort.attach()
  const store = useImagesStore.getState()
  return { port, store }
}

async function loaded(frames = [background, photo, turned]) {
  const created = createStore()
  const loading = created.store.load('3-0')
  await created.port.answerNext(frames)
  await loading
  return created
}

const last = (port: FakeEnginePort): Request => port.requests[port.requests.length - 1]

describe('imagesStore', () => {
  it('picks the topmost image under a point, turned frames included', async () => {
    const { store } = await loaded()
    store.selectAt('3-0', 60, 120)
    expect(useImagesStore.getState().selected).toEqual({ pageId: '3-0', index: 1 })
    store.selectAt('3-0', 290, 70)
    expect(useImagesStore.getState().selected).toEqual({ pageId: '3-0', index: 2 })
    store.selectAt('3-0', 310, 70)
    expect(useImagesStore.getState().selected).toEqual({ pageId: '3-0', index: 0 })
    expect(store.selectedFrame()).toEqual(background)
  })

  it('leaves images that cover half the page or more to the text above them', async () => {
    const { store } = await loaded()
    expect(store.foregroundAt('3-0', 60, 120, 400 * 400)).toBe(1)
    expect(store.foregroundAt('3-0', 10, 10, 400 * 400)).toBeNull()
  })

  it('moves an image, redraws its page and reads the frames again', async () => {
    const { port, store } = await loaded()
    const moved = { ...photo, x: 60 }
    const moving = store.move({ pageId: '3-0', index: 1 }, moved)
    expect(last(port)).toMatchObject({ kind: 'moveImage', pageId: '3-0', index: 1, frame: moved })
    await port.answerNext({ dirtyPages: ['3-0'] })
    expect(last(port)).toMatchObject({ kind: 'images', pageId: '3-0' })
    await port.answerNext([background, moved, turned])
    await moving
    expect(useDocumentStore.getState().pageRevisions['3-0']).toBe(1)
    expect(useImagesStore.getState().pages['3-0'][1]).toEqual(moved)
  })

  it('selects an inserted image and drops the selection of a deleted one', async () => {
    const { port, store } = await loaded()
    const bytes = new Uint8Array([0x89, 0x50])
    const inserting = store.insert('3-0', bytes, 200, 210)
    expect(last(port)).toMatchObject({ kind: 'insertImage', pageId: '3-0', x: 200, y: 210 })
    await port.answerNext({ index: 3, dirtyPages: ['3-0'] })
    await port.answerNext([background, photo, turned, photo])
    await inserting
    expect(useImagesStore.getState().selected).toEqual({ pageId: '3-0', index: 3 })
    const removing = store.removeSelected()
    expect(last(port)).toMatchObject({ kind: 'deleteImage', pageId: '3-0', index: 3 })
    await port.answerNext({ dirtyPages: ['3-0'] })
    await port.answerNext([background, photo, turned])
    await removing
    expect(useImagesStore.getState().selected).toBeNull()
  })

  it('replaces the selected image and forgets a selection the page no longer has', async () => {
    const { port, store } = await loaded()
    store.select({ pageId: '3-0', index: 2 })
    const replacing = store.replaceSelected(new Uint8Array([0xff, 0xd8]))
    expect(last(port)).toMatchObject({ kind: 'replaceImage', pageId: '3-0', index: 2 })
    await port.answerNext({ dirtyPages: ['3-0'] })
    await port.answerNext([background, photo, turned])
    await replacing
    expect(useImagesStore.getState().selected).toEqual({ pageId: '3-0', index: 2 })
    const reloading = store.load('3-0')
    await port.answerNext([background])
    await reloading
    expect(useImagesStore.getState().selected).toBeNull()
  })

  it('selects all matching images across pages and deletes them in one command', async () => {
    const { port, store } = await loaded()
    const loadingSecond = store.load('4-0')
    await port.answerNext([photo])
    await loadingSecond

    store.select({ pageId: '3-0', index: 1 })
    const selectingAll = store.selectAllMatching()
    expect(last(port)).toMatchObject({ kind: 'matchingImages', pageId: '3-0', index: 1 })
    await port.answerNext([
      { pageId: '3-0', index: 1 },
      { pageId: '4-0', index: 0 },
      { pageId: '9-0', index: 2 },
    ])
    await selectingAll

    expect(useImagesStore.getState().allMatchingSelected).toBe(true)
    expect(store.isSelected({ pageId: '3-0', index: 1 })).toBe(true)
    expect(store.isSelected({ pageId: '4-0', index: 0 })).toBe(true)
    expect(store.isSelected({ pageId: '3-0', index: 0 })).toBe(false)

    const removing = store.removeSelected()
    expect(last(port)).toMatchObject({ kind: 'deleteMatchingImages', pageId: '3-0', index: 1 })
    await port.answerNext({ dirtyPages: ['3-0', '4-0', '9-0'] })
    await Promise.resolve()
    const reloadRequests = port.requests.slice(-2)
    expect(reloadRequests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'images', pageId: '3-0' }),
        expect.objectContaining({ kind: 'images', pageId: '4-0' }),
      ]),
    )
    port.answer({ id: reloadRequests[0].id, ok: true, result: [background, turned], revision: '' })
    port.answer({ id: reloadRequests[1].id, ok: true, result: [], revision: '' })
    await removing

    expect(useImagesStore.getState().selected).toBeNull()
    expect(useImagesStore.getState().allMatchingSelected).toBe(false)
    expect(useDocumentStore.getState().pageRevisions['3-0']).toBe(1)
    expect(useDocumentStore.getState().pageRevisions['4-0']).toBe(1)
    expect(useDocumentStore.getState().pageRevisions['9-0']).toBe(1)
  })

  it('shows a notice when no other matching images exist and can return to single selection', async () => {
    const { port, store } = await loaded()
    store.select({ pageId: '3-0', index: 1 })
    const selectingAll = store.selectAllMatching()
    await port.answerNext([{ pageId: '3-0', index: 1 }])
    await selectingAll

    expect(useImagesStore.getState().allMatchingSelected).toBe(false)
    expect(useImagesStore.getState().notice).toBe('No other matching images found')

    const selectingAgain = store.selectAllMatching()
    await port.answerNext([
      { pageId: '3-0', index: 1 },
      { pageId: '4-0', index: 0 },
    ])
    await selectingAgain
    expect(useImagesStore.getState().allMatchingSelected).toBe(true)
    store.selectSingle()
    expect(useImagesStore.getState().allMatchingSelected).toBe(false)
    expect(store.isSelected({ pageId: '4-0', index: 0 })).toBe(false)
  })

  it('supports Ctrl+click multi-image selection, move, replace, delete, and same-position matching', async () => {
    const { port, store } = await loaded()
    const loadingSecond = store.load('4-0')
    await port.answerNext([photo])
    await loadingSecond

    store.toggleChoice({ pageId: '3-0', index: 1 })
    store.toggleChoice({ pageId: '4-0', index: 0 })
    expect(useImagesStore.getState().selectedTargets()).toEqual([
      { pageId: '3-0', index: 1 },
      { pageId: '4-0', index: 0 },
    ])

    // Nudge both images together via moveImagesMany
    const nudging = store.nudgeSelected(5, -3)
    expect(last(port)).toMatchObject({
      kind: 'moveImagesMany',
      targets: [
        { pageId: '3-0', index: 1 },
        { pageId: '4-0', index: 0 },
      ],
      dx: 5,
      dy: -3,
    })
    await port.answerNext({ dirtyPages: ['3-0', '4-0'] })
    await Promise.resolve()
    const moveReloads = port.requests.slice(-2)
    port.answer({ id: moveReloads[0].id, ok: true, result: [background, { ...photo, x: 45, y: 97 }, turned], revision: '' })
    port.answer({ id: moveReloads[1].id, ok: true, result: [{ ...photo, x: 45, y: 97 }], revision: '' })
    await nudging

    // Replace both images together via replaceImagesMany
    const replacing = store.replaceSelected(new Uint8Array([0x89, 0x50]))
    expect(last(port)).toMatchObject({ kind: 'replaceImagesMany' })
    await port.answerNext({ dirtyPages: ['3-0', '4-0'] })
    await Promise.resolve()
    const repReloads = port.requests.slice(-2)
    port.answer({ id: repReloads[0].id, ok: true, result: [background, photo, turned], revision: '' })
    port.answer({ id: repReloads[1].id, ok: true, result: [photo], revision: '' })
    await replacing

    // Find matching by same position
    const matching = store.findMatchingWithOptions('samePosition', 4)
    expect(last(port)).toMatchObject({
      kind: 'matchingImagesWithOptions',
      options: { scope: 'samePosition', positionTolerance: 4, pageIds: null },
    })
    await port.answerNext([
      { pageId: '3-0', index: 1 },
      { pageId: '4-0', index: 0 },
    ])
    await matching
    expect(useImagesStore.getState().allMatchingSelected).toBe(true)

    // Delete both selected images via deleteImagesMany
    const deleting = store.removeSelected()
    expect(last(port)).toMatchObject({ kind: 'deleteImagesMany' })
    await port.answerNext({ dirtyPages: ['3-0', '4-0'] })
    await Promise.resolve()
    const delReloads = port.requests.slice(-2)
    port.answer({ id: delReloads[0].id, ok: true, result: [background, turned], revision: '' })
    port.answer({ id: delReloads[1].id, ok: true, result: [], revision: '' })
    await deleting
    expect(useImagesStore.getState().selectedCount()).toBe(0)
  })

  it('prefers smaller images over a later-drawn watermark, selects the watermark in gaps, and cycles overlaps', async () => {
    const smallLeft = { x: 20, y: 20, width: 60, height: 60, angle: 0 }
    const smallRight = { x: 140, y: 20, width: 60, height: 60, angle: 0 }
    // Watermark covers < 50% of a 400x400 page (220x120 = 26400) and is drawn LAST (index 2).
    const watermark = { x: 10, y: 10, width: 220, height: 120, angle: 0 }
    const { store } = await loaded([smallLeft, smallRight, watermark])
    const pageArea = 400 * 400

    // Clicking on a smaller image hits the smaller image, NOT the later-drawn watermark.
    expect(store.foregroundAt('3-0', 50, 50, pageArea)).toBe(0)
    expect(store.anyAt('3-0', 170, 50)).toBe(1)
    expect(store.imageAboveAt('3-0', 2, 50, 50, pageArea)).toBe(0)
    expect(store.imageAboveAt('3-0', 0, 50, 50, pageArea)).toBeNull()

    // Clicking in the gap between the smaller images selects the watermark.
    expect(store.anyAt('3-0', 110, 50)).toBe(2)
    expect(store.imageAboveAt('3-0', 2, 110, 50, pageArea)).toBeNull()

    // Alt+click cycling steps through smallLeft -> watermark -> smallLeft.
    expect(store.cycleAt('3-0', 50, 50)).toBe(0)
    expect(store.cycleAt('3-0', 50, 50)).toBe(2)
    expect(store.cycleAt('3-0', 50, 50)).toBe(0)
  })

  it('keeps draw-order priority for comparably sized overlapping images', async () => {
    const lower = { x: 40, y: 40, width: 100, height: 100, angle: 0 }
    const upper = { x: 60, y: 60, width: 110, height: 100, angle: 0 }
    const { store } = await loaded([lower, upper])
    expect(store.foregroundAt('3-0', 80, 80, 600 * 600)).toBe(1)
    expect(store.imageAboveAt('3-0', 0, 80, 80, 600 * 600)).toBe(1)
    expect(store.imageAboveAt('3-0', 1, 80, 80, 600 * 600)).toBeNull()
  })

  it('brings an image forward when focused and returns it back when deselected', async () => {
    const { port, store } = await loaded()
    const focusing = store.focus({ pageId: '3-0', index: 0 })
    expect(last(port)).toMatchObject({ kind: 'setFocusedImage', pageId: '3-0', index: 0 })
    await port.answerNext({ dirtyPages: ['3-0'] })
    await focusing
    expect(useImagesStore.getState().focused).toEqual({ pageId: '3-0', index: 0 })
    expect(useImagesStore.getState().selected).toEqual({ pageId: '3-0', index: 0 })
    expect(useDocumentStore.getState().pageRevisions['3-0']).toBe(1)

    // Moving the focused image keeps it focused so it remains brought forward.
    const moved = { ...background, x: 10 }
    const moving = store.move({ pageId: '3-0', index: 0 }, moved)
    await port.answerNext({ dirtyPages: ['3-0'] })
    await port.answerNext([moved, photo, turned])
    await moving
    expect(useImagesStore.getState().focused).toEqual({ pageId: '3-0', index: 0 })

    // Selecting a different image clears focus and asks the engine to return it behind.
    store.select({ pageId: '3-0', index: 1 })
    expect(last(port)).toMatchObject({ kind: 'setFocusedImage', pageId: null, index: null })
    await port.answerNext({ dirtyPages: ['3-0'] })
    expect(useImagesStore.getState().focused).toBeNull()

    // Focusing again and clearing selection also sends setFocusedImage(null).
    const refocus = store.focus({ pageId: '3-0', index: 0 })
    await port.answerNext({ dirtyPages: ['3-0'] })
    await refocus
    store.clearSelection()
    expect(last(port)).toMatchObject({ kind: 'setFocusedImage', pageId: null, index: null })
    await port.answerNext({ dirtyPages: ['3-0'] })
    expect(useImagesStore.getState().focused).toBeNull()
  })

  it('shows what the engine refused', async () => {
    const { port, store } = await loaded()
    const inserting = store.insert('3-0', new Uint8Array([1]), 0, 0)
    await Promise.resolve()
    port.answer({ id: port.lastId, ok: false, error: 'only PNG and JPEG images can be placed' })
    await inserting
    expect(useImagesStore.getState().notice).toBe('only PNG and JPEG images can be placed')
  })
})
