import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyHistory, pathToNode } from '@/lib/historyCodec.ts'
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

function defaultAnswer(kind: string, id: number, rev = '1.0') {
  if (kind === 'open') port.answer({ id, ok: true, result: OPENED, revision: rev })
  else if (kind === 'pages') port.answer({ id, ok: true, result: PAGE, revision: rev })
  else if (kind === 'documentTheme') port.answer({ id, ok: true, result: { defaultTheme: null, pages: [] }, revision: rev })
  else if (kind === 'protection') port.answer({ id, ok: true, result: { encrypted: false, ownerRights: false, permissions: { print: true, printFaithful: true, modify: true, copy: true, annotate: true, fillForms: true, assemble: true }, withheld: [] }, revision: rev })
  else if (kind === 'signatures') port.answer({ id, ok: true, result: [], revision: rev })
  else if (kind === 'outline') port.answer({ id, ok: true, result: [], revision: rev })
  else if (kind === 'comments') port.answer({ id, ok: true, result: [], revision: rev })
  else if (kind === 'fields') port.answer({ id, ok: true, result: [], revision: rev })
  else if (kind === 'hasSignedFields') port.answer({ id, ok: true, result: false, revision: rev })
  else if (kind === 'visibleFingerprint') port.answer({ id, ok: true, result: 'fp-123', revision: rev })
  else if (kind === 'saveWithPieceInfo') port.answer({ id, ok: true, result: new Uint8Array([9, 9]), revision: rev })
  else if (kind === 'saveWithoutPieceInfo') port.answer({ id, ok: true, result: new Uint8Array([8, 8, 8]), revision: rev })
  else if (kind === 'save') port.answer({ id, ok: true, result: new Uint8Array([9, 9]), revision: rev })
  else port.answer({ id, ok: true, result: { dirtyPages: ['3-0'] }, revision: rev })
}

function snapshotIds(): Set<number> {
  return new Set(port.requests.map((req) => req.id))
}

async function flushReplayRequests(
  handler: (kind: string, id: number, req: Record<string, unknown>) => void,
  done: Promise<unknown>,
  alreadyAnswered: Set<number> = new Set(),
) {
  let finished = false
  void done.finally(() => {
    finished = true
  })
  while (!finished) {
    const pending = port.requests.filter((req) => !alreadyAnswered.has(req.id))
    for (const req of pending) {
      alreadyAnswered.add(req.id)
      handler(req.kind, req.id, req as unknown as Record<string, unknown>)
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  await done
}

describe('historyStore (branching & PieceInfo)', () => {
  it('records mutations including binary assets before transfer and pairs previewEdit with commitEdit', async () => {
    const insert = engine.request({ kind: 'insertImage', pageId: '3-0', bytes: new Uint8Array([7, 8, 9]), x: 10, y: 20 })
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
    const path = pathToNode(save!.history.nodes, save!.history.headId)
    expect(path.map((node) => node.label)).toEqual(['Insert image', 'Edit text'])
    expect(save?.blobs).toHaveLength(1)
    expect(save?.blobs[0].bytes).toEqual(new Uint8Array([7, 8, 9]))
    expect(path[1].prelude[0]).toMatchObject({ kind: 'previewEdit', pageId: '3-0' })
  })

  it('forks a new branch instead of deleting later edits when editing from an earlier step', async () => {
    const first = engine.request({ kind: 'rotatePages', pageIds: ['3-0'], quarterTurns: 1 })
    await port.answerNext({ pages: PAGE, dirtyPages: ['3-0'] }, '2.0')
    await first

    const second = engine.request({ kind: 'deleteComment', pageId: '3-0', commentId: 'c1' })
    await port.answerNext({ dirtyPages: ['3-0'] }, '3.0')
    await second

    await useHistoryStore.getState().prepareSave()
    const firstId = pathToNode(useHistoryStore.getState().nodes, useHistoryStore.getState().headId)[0].id

    const beforeCheckout = snapshotIds()
    const checkingOut = useHistoryStore.getState().checkout(firstId)
    await flushReplayRequests((kind, id) => defaultAnswer(kind, id, '4.0'), checkingOut, beforeCheckout)

    const forked = engine.request({ kind: 'insertBlankPage', before: null, width: 612, height: 792 })
    await port.answerNext({ pages: PAGE, dirtyPages: ['9-0'] }, '5.0')
    await forked
    await useHistoryStore.getState().prepareSave()

    const state = useHistoryStore.getState()
    expect(Object.keys(state.nodes)).toHaveLength(3)
    expect(Object.values(state.branches).map((b) => b.name)).toEqual(['Main', 'Branch 2'])
    state.renameBranch('branch-2', 'Alt Layout')
    expect(useHistoryStore.getState().branches['branch-2'].name).toBe('Alt Layout')
  })

  it('stops at the first replay conflict and lets the user drop the conflicting edit', async () => {
    const first = engine.request({ kind: 'insertBlankPage', before: null, width: 612, height: 792 })
    await port.answerNext({ pages: PAGE, dirtyPages: ['9-0'] }, '2.0')
    await first

    const second = engine.request({ kind: 'rotatePages', pageIds: ['9-0'], quarterTurns: 1 })
    await port.answerNext({ pages: PAGE, dirtyPages: ['9-0'] }, '3.0')
    await second

    await useHistoryStore.getState().prepareSave()
    const insertId = pathToNode(useHistoryStore.getState().nodes, useHistoryStore.getState().headId)[0].id

    const beforeDelete = snapshotIds()
    const deleting = useHistoryStore.getState().deleteNode(insertId)
    await flushReplayRequests((kind, id) => {
      if (kind === 'rotatePages') port.answer({ id, ok: false, error: 'page 9-0 not found' })
      else defaultAnswer(kind, id)
    }, deleting, beforeDelete)

    const conflict = useHistoryStore.getState().conflict
    expect(conflict?.nodeLabel).toBe('Rotate page')
    expect(conflict?.message).toBe('page 9-0 not found')

    const beforeDrop = snapshotIds()
    const dropping = useHistoryStore.getState().dropConflict()
    await flushReplayRequests((kind, id) => defaultAnswer(kind, id), dropping, beforeDrop)
    expect(useHistoryStore.getState().conflict).toBeNull()
    expect(Object.keys(useHistoryStore.getState().nodes)).toHaveLength(0)
    expect(useHistoryStore.getState().headId).toBeNull()
  })

  it('embeds history, original PDF, and GCd blobs in PieceInfo and skips signed PDFs', async () => {
    const insert = engine.request({ kind: 'replaceImage', pageId: '3-0', index: 0, bytes: new Uint8Array([4, 5, 6]) })
    await port.answerNext({ dirtyPages: ['3-0'] }, '2.0')
    await insert
    await useHistoryStore.getState().prepareSave()

    let sentPayload: Record<string, unknown> | undefined
    const beforeSave = snapshotIds()
    const saving = useHistoryStore.getState().saveWithEmbeddedHistory(false)
    await flushReplayRequests((kind, id, req) => {
      if (kind === 'saveWithPieceInfo') sentPayload = req
      defaultAnswer(kind, id, '2.0')
    }, saving, beforeSave)

    expect(sentPayload?.fingerprint).toBe('fp-123')
    const sentBlobs = sentPayload?.blobs as Array<{ bytes: Uint8Array }>
    expect(sentBlobs).toHaveLength(1)
    expect(sentBlobs[0].bytes).toEqual(new Uint8Array([4, 5, 6]))

    // Signed PDFs bypass PieceInfo embedding so signatures stay valid.
    const beforeSigned = snapshotIds()
    const savingSigned = useHistoryStore.getState().saveWithEmbeddedHistory(false)
    const asked: string[] = []
    await flushReplayRequests((kind, id) => {
      asked.push(kind)
      if (kind === 'hasSignedFields') port.answer({ id, ok: true, result: true, revision: '2.0' })
      else defaultAnswer(kind, id, '2.0')
    }, savingSigned, beforeSigned)
    expect(asked).toContain('save')
    expect(asked).not.toContain('saveWithPieceInfo')
  })

  it('auto-hydrates matching PieceInfo and flags mismatches from external editors', async () => {
    const embedded = emptyHistory()
    const historyJson = new TextEncoder().encode(JSON.stringify(embedded))
    const beforeHydrate = snapshotIds()
    const hydrate = useHistoryStore.getState().inspectPieceInfoOnOpen(docId, false)
    await flushReplayRequests((kind, id) => {
      if (kind === 'readPieceInfoMeta') port.answer({ id, ok: true, result: { lastModified: 'D:2026', version: 1, fingerprint: 'fp-123', blobHashes: ['b1'] }, revision: '1.0' })
      else if (kind === 'readPieceInfoHistory') port.answer({ id, ok: true, result: historyJson, revision: '1.0' })
      else if (kind === 'readPieceInfoOriginal') port.answer({ id, ok: true, result: new Uint8Array([1, 2, 3]), revision: '1.0' })
      else if (kind === 'readPieceInfoBlob') port.answer({ id, ok: true, result: new Uint8Array([7, 7]), revision: '1.0' })
      else defaultAnswer(kind, id)
    }, hydrate, beforeHydrate)
    expect(useHistoryStore.getState().pieceInfoMismatch).toBeNull()
    expect((await documentLibrary.getBlobs(['b1'])).get('b1')).toEqual(new Uint8Array([7, 7]))

    // Mismatch case: external editor changed visible pages.
    const beforeMismatch = snapshotIds()
    const mismatchCheck = useHistoryStore.getState().inspectPieceInfoOnOpen(docId, false)
    await flushReplayRequests((kind, id) => {
      if (kind === 'readPieceInfoMeta') port.answer({ id, ok: true, result: { lastModified: 'D:2026', version: 1, fingerprint: 'OLD-FP', blobHashes: [] }, revision: '1.0' })
      else if (kind === 'visibleFingerprint') port.answer({ id, ok: true, result: 'NEW-FP', revision: '1.0' })
      else defaultAnswer(kind, id)
    }, mismatchCheck, beforeMismatch)
    expect(useHistoryStore.getState().pieceInfoMismatch).toMatchObject({
      embeddedFingerprint: 'OLD-FP',
      visibleFingerprint: 'NEW-FP',
    })
  })

  it('replays backwards on undo when reopened with empty WASM undo stack', async () => {
    await useHistoryStore.getState().recordMutation(
      { kind: 'rotatePages', pageIds: ['3-0'], quarterTurns: 1 },
      [],
      { dirtyPages: ['3-0'] },
      1000,
    )
    const saved = await useHistoryStore.getState().prepareSave()
    useHistoryStore.getState().attach(docId, new Uint8Array([1, 2, 3]), saved!.history)

    const beforeUndo = snapshotIds()
    const undoing = useHistoryStore.getState().undo()
    await flushReplayRequests((kind, id) => defaultAnswer(kind, id), undoing, beforeUndo)
    expect(useHistoryStore.getState().headId).toBeNull()
  })

  it('strips PieceInfo when clearing history after redaction without triggering autosave conflict', async () => {
    const redaction = useRedactionStore.getState()
    redaction.requestApply()
    const applying = redaction.apply()
    await port.answerNext({ dirtyPages: ['3-0'] }, '2.0')
    await applying
    expect(useRedactionStore.getState().askClearHistory).toBe(true)

    const clearing = useRedactionStore.getState().clearHistoryAfterRedaction()
    await vi.waitFor(() => expect(port.requests.some((req) => req.kind === 'saveWithoutPieceInfo')).toBe(true))
    const stripReq = port.requests.find((req) => req.kind === 'saveWithoutPieceInfo')!
    port.answer({ id: stripReq.id, ok: true, result: new Uint8Array([8, 8, 8]), revision: '2.0' })
    await clearing

    expect(useRedactionStore.getState().askClearHistory).toBe(false)
    expect(Object.keys(useHistoryStore.getState().nodes)).toHaveLength(0)
    expect(await documentLibrary.getOriginal(docId)).toEqual(new Uint8Array([8, 8, 8]))
    expect(useAutoSaveStore.getState().status).toBe('saved')
  })

  it('flags non-replayable protect steps without storing passwords', async () => {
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
    expect(Object.values(saved!.history.nodes)[0].nonReplayable).toBe(true)
  })
})
