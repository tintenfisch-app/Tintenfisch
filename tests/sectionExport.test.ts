import { describe, expect, it } from 'vitest'
import { emptyHistory } from '@/lib/historyCodec.ts'
import { EngineHost, type EngineBackend } from '@/worker/EngineHost.ts'

/**
 * Lightweight stateful engine stub modeling sequential ObjId allocation and page ordering
 * so we can verify `buildSectionExport` tracks moved-in/moved-out ObjIds and preserves invariants.
 */
function statefulBackend() {
  let nextObj = 100
  let livePages = ['1-0', '2-0']
  let savedHistoryJson: Uint8Array = new Uint8Array(0)
  let savedOriginalPdf: Uint8Array = new Uint8Array(0)
  const savedBlobs = new Map<string, Uint8Array>()
  const ops: string[] = []
  let backup: string[] | null = null

  const mock = {
    beginScratch: () => {
      backup = [...livePages]
      livePages = ['a1-0', 'a2-0']
      return livePages.map((id) => ({ id, width: 612, height: 792, rotate: 0 }))
    },
    endScratch: () => {
      if (backup) livePages = backup
      backup = null
    },
    registerFontReplacement: () => {},
    pages: () => livePages.map((id) => ({ id, width: 612, height: 792, rotate: 0 })),
    insertDocument: (_bytes: Uint8Array, _pw: string, before: string | null) => {
      const id = `new-${nextObj++}-0`
      const at = before ? livePages.indexOf(before) : -1
      if (at >= 0) livePages.splice(at, 0, id)
      else livePages.push(id)
      ops.push(`insertDocument:${id}@${before ?? 'end'}`)
      return {
        status: 'inserted',
        pages: livePages.map((pid) => ({ id: pid, width: 612, height: 792, rotate: 0 })),
        inserted: [id],
      }
    },
    deletePages: (pageIds: string[]) => {
      const gone = new Set(pageIds)
      livePages = livePages.filter((id) => !gone.has(id))
      ops.push(`deletePages:${pageIds.join(',')}`)
      return { pages: livePages.map((id) => ({ id, width: 612, height: 792, rotate: 0 })), dirtyPages: [] }
    },
    movePages: (pageIds: string[], before: string | null) => {
      const moving = new Set(pageIds)
      const moved = livePages.filter((id) => moving.has(id))
      livePages = livePages.filter((id) => !moving.has(id))
      const at = before ? livePages.indexOf(before) : -1
      if (at >= 0) livePages.splice(at, 0, ...moved)
      else livePages.push(...moved)
      ops.push(`movePages:${pageIds.join(',')}@${before ?? 'end'}`)
      return { pages: livePages.map((id) => ({ id, width: 612, height: 792, rotate: 0 })), dirtyPages: [] }
    },
    rotatePages: (pageIds: string[], turns: number) => {
      ops.push(`rotatePages:${pageIds.join(',')}:${turns}`)
      return { pages: livePages.map((id) => ({ id, width: 612, height: 792, rotate: 0 })), dirtyPages: pageIds }
    },
    extractPages: (pageIds: string[]) => {
      ops.push(`extractPages:${pageIds.join(',')}`)
      return new Uint8Array([37, 80, 68, 70])
    },
    attachPieceInfoToPdf: (pdf: Uint8Array, _lm: string, historyJson: Uint8Array, originalPdf: Uint8Array) => {
      savedHistoryJson = historyJson
      savedOriginalPdf = originalPdf
      ops.push('attachPieceInfoToPdf')
      return pdf
    },
    hasSignedFields: () => false,
    visibleFingerprint: () => 'fp-scratch',
    beginPieceInfoSave: (_lm: string, _fp: string, historyJson: Uint8Array, originalPdf: Uint8Array) => {
      savedHistoryJson = historyJson
      savedOriginalPdf = originalPdf
      savedBlobs.clear()
    },
    addPieceInfoBlob: (hash: string, bytes: Uint8Array) => {
      savedBlobs.set(hash, bytes)
    },
    finishPieceInfoSave: () => {
      ops.push(`finishPieceInfoSave:${livePages.join(',')}`)
      return new Uint8Array([1, 2, 3, 4])
    },
    save: () => new Uint8Array([9, 9]),
    revision: () => '1.0',
  } as unknown as EngineBackend

  return {
    mock,
    ops,
    getHistory: () => JSON.parse(new TextDecoder().decode(savedHistoryJson)),
    getOriginal: () => savedOriginalPdf,
    getBlobs: () => savedBlobs,
    getLivePages: () => [...livePages],
  }
}

describe('buildSectionExport exact replay & ObjId tracking', () => {
  it('converts a cross-section moved-in page to insertDocument and remaps subsequent edits to the new ObjId', () => {
    const state = statefulBackend()
    const host = new EngineHost(state.mock, async () => undefined)
    const b1Snapshot = new Uint8Array([37, 80, 68, 70, 45, 49])

    const { response } = host.handle({
      id: 1,
      priority: 'interactive',
      kind: 'buildSectionExport',
      sectionId: 'sec-a',
      originalPdf: new Uint8Array([37, 80, 68, 70]),
      priorHistoryJson: JSON.stringify(emptyHistory()),
      priorActiveSteps: [],
      sessionSteps: [
        {
          id: 'step-move',
          label: 'Move page',
          category: 'page',
          timestamp: 10,
          enabled: true,
          pageIds: ['b1-session'],
          blobHashes: ['hash-b1'],
          kind: 'move',
          moveMeta: {
            movedPageIds: ['b1-session'],
            fromSectionByPage: { 'b1-session': 'sec-b' },
            toSectionId: 'sec-a',
            beforePageId: 'a2-session',
            targetOrder: ['a1-session', 'b1-session', 'a2-session'],
            sourceOrders: { 'sec-b': ['b2-session'] },
            pagePdfBlobs: { 'b1-session': 'hash-b1' },
          },
        },
        {
          id: 'step-rotate',
          label: 'Rotate page',
          category: 'page',
          timestamp: 20,
          enabled: true,
          pageIds: ['b1-session'],
          blobHashes: [],
          kind: 'direct',
          command: { kind: 'rotatePages', pageIds: ['b1-session'], quarterTurns: 1 },
          serializedCommand: { kind: 'rotatePages', pageIds: ['b1-session'], quarterTurns: 1 },
        },
      ],
      initialLiveToExport: [
        ['a1-session', 'a1-0'],
        ['a2-session', 'a2-0'],
      ],
      expectedSectionPageIds: ['a1-session', 'b1-session', 'a2-session'],
      initialSessionPageIds: ['a1-session', 'a2-session'],
      fonts: [],
      archiveBlobs: [],
      moveSnapshotBlobs: [{ hash: 'hash-b1', bytes: b1Snapshot }],
      fallbackPageIds: ['a1-session', 'b1-session', 'a2-session'],
      lastModified: 'D:20261226160000Z',
      optimize: false,
      includeHistory: true,
    })

    expect(response.ok).toBe(true)
    if (!response.ok) return
    expect((response.result as { usedFallbackBaseline: boolean }).usedFallbackBaseline).toBe(false)
    // Verify the exact scratch sequence: insert b1 before a2-0 -> rotate new-100-0 -> save [a1-0, new-100-0, a2-0].
    expect(state.ops).toEqual([
      'insertDocument:new-100-0@a2-0',
      'rotatePages:new-100-0:1',
      'finishPieceInfoSave:a1-0,new-100-0,a2-0',
    ])
    // Live document pages untouched after endScratch().
    expect(state.getLivePages()).toEqual(['1-0', '2-0'])
    // Embedded history has 2 clean replayable steps using exact scratch ObjIds & saved blob.
    const history = state.getHistory()
    const nodes = Object.values(history.nodes) as Array<{ label: string; command: Record<string, unknown>; blobHashes: string[] }>
    expect(nodes).toHaveLength(2)
    expect(nodes[0].label).toBe('Add moved page')
    expect(nodes[0].command).toEqual({
      kind: 'insertDocument',
      bytes: { __blob: 'hash-b1' },
      password: '',
      before: 'a2-0',
    })
    expect(nodes[1].command).toEqual({
      kind: 'rotatePages',
      pageIds: ['new-100-0'],
      quarterTurns: 1,
    })
    expect(state.getBlobs().get('hash-b1')).toEqual(b1Snapshot)
  })

  it('converts a cross-section moved-out page to deletePages and ignores whole-section reorders', () => {
    const state = statefulBackend()
    const host = new EngineHost(state.mock, async () => undefined)

    const { response } = host.handle({
      id: 2,
      priority: 'interactive',
      kind: 'buildSectionExport',
      sectionId: 'sec-a',
      originalPdf: new Uint8Array([37, 80, 68, 70]),
      priorHistoryJson: JSON.stringify(emptyHistory()),
      priorActiveSteps: [],
      sessionSteps: [
        {
          id: 'step-section-swap',
          label: 'Move pages',
          category: 'page',
          timestamp: 5,
          enabled: true,
          pageIds: ['a1-session', 'a2-session'],
          blobHashes: [],
          kind: 'move',
          moveMeta: {
            movedPageIds: [],
            fromSectionByPage: {},
            toSectionId: 'sec-a',
            beforePageId: 'other-pdf-first',
            targetOrder: [],
            sourceOrders: {},
          },
        },
        {
          id: 'step-move-out',
          label: 'Move page',
          category: 'page',
          timestamp: 10,
          enabled: true,
          pageIds: ['a1-session'],
          blobHashes: [],
          kind: 'move',
          moveMeta: {
            movedPageIds: ['a1-session'],
            fromSectionByPage: { 'a1-session': 'sec-a' },
            toSectionId: 'sec-b',
            beforePageId: 'b1-session',
            targetOrder: ['a1-session', 'b1-session'],
            sourceOrders: { 'sec-a': ['a2-session'] },
          },
        },
      ],
      initialLiveToExport: [
        ['a1-session', 'a1-0'],
        ['a2-session', 'a2-0'],
      ],
      expectedSectionPageIds: ['a2-session'],
      initialSessionPageIds: ['a1-session', 'a2-session'],
      fonts: [],
      archiveBlobs: [],
      moveSnapshotBlobs: [],
      fallbackPageIds: ['a2-session'],
      lastModified: 'D:20261226160000Z',
      optimize: false,
      includeHistory: true,
    })

    expect(response.ok).toBe(true)
    if (!response.ok) return
    expect((response.result as { usedFallbackBaseline: boolean }).usedFallbackBaseline).toBe(false)
    expect(state.ops).toEqual(['deletePages:a1-0', 'finishPieceInfoSave:a2-0'])
    const nodes = Object.values(state.getHistory().nodes) as Array<{ label: string; command: Record<string, unknown> }>
    expect(nodes).toHaveLength(1)
    expect(nodes[0].label).toBe('Move page out')
    expect(nodes[0].command).toEqual({ kind: 'deletePages', pageIds: ['a1-0'] })
  })

  it('falls back safely to a clean self-baseline when moved-in snapshot is missing so pages are never lost', () => {
    const state = statefulBackend()
    const host = new EngineHost(state.mock, async () => undefined)

    const { response } = host.handle({
      id: 3,
      priority: 'interactive',
      kind: 'buildSectionExport',
      sectionId: 'sec-a',
      originalPdf: new Uint8Array([37, 80, 68, 70]),
      priorHistoryJson: JSON.stringify(emptyHistory()),
      priorActiveSteps: [],
      sessionSteps: [
        {
          id: 'step-move-missing-blob',
          label: 'Move page',
          category: 'page',
          timestamp: 10,
          enabled: true,
          pageIds: ['b1-session'],
          blobHashes: [],
          kind: 'move',
          moveMeta: {
            movedPageIds: ['b1-session'],
            fromSectionByPage: { 'b1-session': 'sec-b' },
            toSectionId: 'sec-a',
            beforePageId: 'a2-session',
            targetOrder: ['a1-session', 'b1-session', 'a2-session'],
            sourceOrders: { 'sec-b': ['b2-session'] },
          },
        },
      ],
      initialLiveToExport: [
        ['a1-session', 'a1-0'],
        ['a2-session', 'a2-0'],
      ],
      expectedSectionPageIds: ['a1-session', 'b1-session', 'a2-session'],
      initialSessionPageIds: ['a1-session', 'a2-session'],
      fonts: [],
      archiveBlobs: [],
      moveSnapshotBlobs: [],
      fallbackPageIds: ['a1-session', 'b1-session', 'a2-session'],
      lastModified: 'D:20261226160000Z',
      optimize: false,
      includeHistory: true,
    })

    expect(response.ok).toBe(true)
    if (!response.ok) return
    expect((response.result as { usedFallbackBaseline: boolean }).usedFallbackBaseline).toBe(true)
    expect(state.ops).toEqual(['extractPages:a1-session,b1-session,a2-session', 'attachPieceInfoToPdf'])
    expect(state.getLivePages()).toEqual(['1-0', '2-0'])
    expect(Object.keys(state.getHistory().nodes)).toHaveLength(0)
  })
})
