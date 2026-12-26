import { beforeEach, describe, expect, it, vi } from 'vitest'
import { documentLibrary } from '@/services/DocumentLibrary.ts'
import { engine } from '@/services/EngineClient.ts'
import { useAutoSaveStore } from '@/stores/autoSaveStore.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useRedactionStore } from '@/stores/redactionStore.ts'
import { FakeEnginePort } from '@tests/fakes/FakeEnginePort.ts'

const OPENED = { status: 'opened' as const, version: '1.7', byteLength: 3, objectCount: 5, pageCount: 1, repaired: false, xfa: 'absent' as const }
const PAGE = [{ id: '3-0', width: 612, height: 792, rotate: 0 }]

let port: FakeEnginePort
let docId: string
let docModified: number

beforeEach(async () => {
  port = FakeEnginePort.attach()
  useHistoryStore.getState().detach()
  const stored = await documentLibrary.add('sample.pdf', new Uint8Array([1, 2, 3]))
  docId = stored.id
  docModified = stored.modified
  const opening = useDocumentStore.getState().open('sample.pdf', new Uint8Array([1, 2, 3]))
  await port.answerNext(OPENED, '1.0')
  await port.answerNext(PAGE, '1.0')
  await opening
  useHistoryStore.getState().attach(docId, new Uint8Array([1, 2, 3]), null)
  useAutoSaveStore.getState().track(docId, docModified)
})

async function flushReplayRequests(handler: (kind: string, id: number, req: Record<string, unknown>) => void, done: Promise<unknown>) {
  const answered = new Set<number>(port.requests.map((req) => req.id))
  let finished = false
  void done.finally(() => {
    finished = true
  })
  while (!finished) {
    const pending = port.requests.filter((req) => !answered.has(req.id))
    for (const req of pending) {
      answered.add(req.id)
      handler(req.kind, req.id, req as unknown as Record<string, unknown>)
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  await done
}

describe('historyStore', () => {
  it('records mutations including binary assets before transfer and pairs previewEdit with commitEdit', async () => {
    const imgBytes = new Uint8Array([7, 8, 9])
    const insert = engine.request({ kind: 'insertImage', pageId: '3-0', bytes: imgBytes, x: 10, y: 20 })
    await port.answerNext({ index: 0, dirtyPages: ['3-0'] }, '2.0')
    await insert

    const preview = engine.request({
      kind: 'previewEdit',
      pageId: '3-0',
      line: 0,
      draft: { clusters: ['x'], caret: 1, dx: 0, dy: 0, width: null, styles: [], selection: null },
    })
    await port.answerNext({ caret: null, frame: { x: 0, y: 0, width: 10, height: 10, angle: 0 }, selection: [] }, '2.0')
    await preview

    const commit = engine.request({ kind: 'commitEdit', uiState: '' })
    await port.answerNext({ dirtyPages: ['3-0'] }, '3.0')
    await commit

    const save = await useHistoryStore.getState().prepareSave()
    expect(save?.history.entries.map((entry) => entry.label)).toEqual(['Insert image', 'Edit text'])
    expect(save?.history.activeIndex).toBe(1)
    expect(save?.blobs).toHaveLength(1)
    expect(save?.blobs[0].bytes).toEqual(new Uint8Array([7, 8, 9]))
    expect(save?.history.entries[1].prelude).toHaveLength(1)
    expect(save?.history.entries[1].prelude[0]).toMatchObject({ kind: 'previewEdit', pageId: '3-0' })
  })

  it('replays enabled entries when toggling, deleting, or jumping to original', async () => {
    const first = engine.request({ kind: 'rotatePages', pageIds: ['3-0'], quarterTurns: 1 })
    await port.answerNext({ pages: PAGE, dirtyPages: ['3-0'] }, '2.0')
    await first

    const second = engine.request({ kind: 'deleteComment', pageId: '3-0', commentId: 'c1' })
    await port.answerNext({ dirtyPages: ['3-0'] }, '3.0')
    await second

    await useHistoryStore.getState().prepareSave()
    const [firstEntry] = useHistoryStore.getState().entries
    const replayed: string[] = []
    const toggling = useHistoryStore.getState().toggleEntry(firstEntry.id)
    await flushReplayRequests((kind, id) => {
      replayed.push(kind)
      if (kind === 'open') port.answer({ id, ok: true, result: OPENED, revision: '1.0' })
      else if (kind === 'pages') port.answer({ id, ok: true, result: PAGE, revision: '4.0' })
      else if (kind === 'documentTheme') port.answer({ id, ok: true, result: { defaultTheme: null, pages: [] }, revision: '4.0' })
      else if (kind === 'protection') port.answer({ id, ok: true, result: { encrypted: false, ownerRights: false, permissions: { print: true, printFaithful: true, modify: true, copy: true, annotate: true, fillForms: true, assemble: true }, withheld: [] }, revision: '4.0' })
      else if (kind === 'signatures') port.answer({ id, ok: true, result: [], revision: '4.0' })
      else if (kind === 'outline') port.answer({ id, ok: true, result: [], revision: '4.0' })
      else if (kind === 'comments') port.answer({ id, ok: true, result: [], revision: '4.0' })
      else if (kind === 'fields') port.answer({ id, ok: true, result: [], revision: '4.0' })
      else if (kind === 'save') port.answer({ id, ok: true, result: new Uint8Array([4, 4]), revision: '4.0' })
      else port.answer({ id, ok: true, result: { dirtyPages: ['3-0'] }, revision: '4.0' })
    }, toggling)

    expect(replayed.slice(0, 3)).toEqual(['open', 'deleteComment', 'pages'])
    expect(useHistoryStore.getState().entries[0].enabled).toBe(false)
    expect(useHistoryStore.getState().activeIndex).toBe(1)

    const reverted: string[] = []
    const reverting = useHistoryStore.getState().revertToOriginal()
    await flushReplayRequests((kind, id) => {
      reverted.push(kind)
      if (kind === 'open') port.answer({ id, ok: true, result: OPENED, revision: '1.0' })
      else if (kind === 'pages') port.answer({ id, ok: true, result: PAGE, revision: '1.0' })
      else if (kind === 'documentTheme') port.answer({ id, ok: true, result: { defaultTheme: null, pages: [] }, revision: '1.0' })
      else if (kind === 'protection') port.answer({ id, ok: true, result: { encrypted: false, ownerRights: false, permissions: { print: true, printFaithful: true, modify: true, copy: true, annotate: true, fillForms: true, assemble: true }, withheld: [] }, revision: '1.0' })
      else if (kind === 'signatures') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'outline') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'comments') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'fields') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'save') port.answer({ id, ok: true, result: new Uint8Array([1, 2, 3]), revision: '1.0' })
      else port.answer({ id, ok: true, result: { dirtyPages: ['3-0'] }, revision: '1.0' })
    }, reverting)

    expect(reverted.slice(0, 2)).toEqual(['open', 'pages'])
    expect(useHistoryStore.getState().activeIndex).toBe(-1)
  })

  it('stops at the first replay conflict and lets the user drop the conflicting edit', async () => {
    const first = engine.request({ kind: 'insertBlankPage', before: null, width: 612, height: 792 })
    await port.answerNext({ pages: PAGE, dirtyPages: ['9-0'] }, '2.0')
    await first

    const second = engine.request({ kind: 'rotatePages', pageIds: ['9-0'], quarterTurns: 1 })
    await port.answerNext({ pages: PAGE, dirtyPages: ['9-0'] }, '3.0')
    await second

    await useHistoryStore.getState().prepareSave()
    const [insertEntry] = useHistoryStore.getState().entries

    const deleting = useHistoryStore.getState().deleteEntry(insertEntry.id)
    await flushReplayRequests((kind, id) => {
      if (kind === 'open') port.answer({ id, ok: true, result: OPENED, revision: '1.0' })
      else if (kind === 'rotatePages') port.answer({ id, ok: false, error: 'page 9-0 not found' })
      else port.answer({ id, ok: true, result: {}, revision: '1.0' })
    }, deleting)

    const conflict = useHistoryStore.getState().conflict
    expect(conflict).not.toBeNull()
    expect(conflict?.entryLabel).toBe('Rotate page')
    expect(conflict?.message).toBe('page 9-0 not found')

    const dropping = useHistoryStore.getState().dropConflict()
    await flushReplayRequests((kind, id) => {
      if (kind === 'open') port.answer({ id, ok: true, result: OPENED, revision: '1.0' })
      else if (kind === 'pages') port.answer({ id, ok: true, result: PAGE, revision: '1.0' })
      else if (kind === 'documentTheme') port.answer({ id, ok: true, result: { defaultTheme: null, pages: [] }, revision: '1.0' })
      else if (kind === 'protection') port.answer({ id, ok: true, result: { encrypted: false, ownerRights: false, permissions: { print: true, printFaithful: true, modify: true, copy: true, annotate: true, fillForms: true, assemble: true }, withheld: [] }, revision: '1.0' })
      else if (kind === 'signatures') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'outline') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'comments') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'fields') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'save') port.answer({ id, ok: true, result: new Uint8Array([1, 2, 3]), revision: '1.0' })
      else port.answer({ id, ok: true, result: { dirtyPages: ['3-0'] }, revision: '1.0' })
    }, dropping)

    expect(useHistoryStore.getState().conflict).toBeNull()
    expect(useHistoryStore.getState().entries).toHaveLength(0)
    expect(useHistoryStore.getState().activeIndex).toBe(-1)
  })

  it('replays backwards on undo when reopened with empty WASM undo stack', async () => {
    await useHistoryStore.getState().recordMutation(
      { kind: 'rotatePages', pageIds: ['3-0'], quarterTurns: 1 },
      [],
      { dirtyPages: ['3-0'] },
      1000,
    )
    const saved = await useHistoryStore.getState().prepareSave()
    // Simulate closing and reopening from cached PDF (WASM undo depth resets to 0).
    useHistoryStore.getState().attach(docId, new Uint8Array([1, 2, 3]), saved!.history)

    const undoing = useHistoryStore.getState().undo()
    await flushReplayRequests((kind, id) => {
      if (kind === 'open') port.answer({ id, ok: true, result: OPENED, revision: '1.0' })
      else if (kind === 'pages') port.answer({ id, ok: true, result: PAGE, revision: '1.0' })
      else if (kind === 'documentTheme') port.answer({ id, ok: true, result: { defaultTheme: null, pages: [] }, revision: '1.0' })
      else if (kind === 'protection') port.answer({ id, ok: true, result: { encrypted: false, ownerRights: false, permissions: { print: true, printFaithful: true, modify: true, copy: true, annotate: true, fillForms: true, assemble: true }, withheld: [] }, revision: '1.0' })
      else if (kind === 'signatures') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'outline') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'comments') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'fields') port.answer({ id, ok: true, result: [], revision: '1.0' })
      else if (kind === 'save') port.answer({ id, ok: true, result: new Uint8Array([1, 2, 3]), revision: '1.0' })
      else port.answer({ id, ok: true, result: { dirtyPages: ['3-0'] }, revision: '1.0' })
    }, undoing)

    expect(useHistoryStore.getState().activeIndex).toBe(-1)
  })

  it('prompts to clear history on redaction and resets baseline without triggering autosave conflict', async () => {
    const redaction = useRedactionStore.getState()
    redaction.requestApply()
    const applying = redaction.apply()
    await port.answerNext({ dirtyPages: ['3-0'] }, '2.0')
    await applying

    expect(useRedactionStore.getState().askClearHistory).toBe(true)

    const clearing = useRedactionStore.getState().clearHistoryAfterRedaction()
    await vi.waitFor(() => expect(port.requests.some((req) => req.kind === 'save')).toBe(true))
    const saveReq = port.requests.find((req) => req.kind === 'save')!
    port.answer({ id: saveReq.id, ok: true, result: new Uint8Array([8, 8, 8]), revision: '2.0' })
    await clearing

    expect(useRedactionStore.getState().askClearHistory).toBe(false)
    expect(useHistoryStore.getState().entries).toHaveLength(0)
    expect(await documentLibrary.getOriginal(docId)).toEqual(new Uint8Array([8, 8, 8]))
    expect(useAutoSaveStore.getState().status).toBe('saved')
  })

  it('flags non-replayable protect steps as conflicts without storing passwords', async () => {
    const protecting = engine.request({
      kind: 'protect',
      userPassword: 'my-secret-password',
      ownerPassword: 'my-owner-password',
      permissions: { print: true, printFaithful: true, modify: false, copy: false, annotate: false, fillForms: false, assemble: false },
      entropy: new Uint8Array([1, 2, 3]),
    })
    await port.answerNext(undefined, '2.0')
    await protecting

    const saved = await useHistoryStore.getState().prepareSave()
    const serialized = JSON.stringify(saved?.history)
    expect(serialized).not.toContain('my-secret-password')
    expect(serialized).not.toContain('my-owner-password')
    expect(saved?.history.entries[0].nonReplayable).toBe(true)
  })
})
