import { describe, expect, it } from 'vitest'
import {
  allReferencedBlobHashes,
  appendNode,
  canReplayUndo,
  classifyCommand,
  deleteSubtree,
  detectAssetFormat,
  downloadableAssetOf,
  emptyHistory,
  extractBlobs,
  MAIN_BRANCH_ID,
  nextEnabledChild,
  normalizeHistory,
  pathToNode,
  previousEnabledOnPath,
  rehydrateBlobs,
  sanitizeCommandForHistory,
  spliceDeleteNode,
} from '@/lib/historyCodec.ts'
import type { Command } from '@/types/protocol.ts'

function draft(id: string, label: string, timestamp: number, blobHashes: string[] = [], enabled = true) {
  return {
    id,
    label,
    category: 'page' as const,
    timestamp,
    enabled,
    pageIds: ['3-0'],
    prelude: [],
    command: { kind: 'rotatePages', pageIds: ['3-0'], quarterTurns: 1 },
    blobHashes,
  }
}

describe('historyCodec', () => {
  it('extracts and deduplicates binary blobs and rehydrates fresh Uint8Arrays', async () => {
    const shared = new Uint8Array([10, 20, 30])
    const payload = { a: shared, b: shared.slice(), nested: { list: [new Uint8Array([1, 2])] } }
    const { serialized, blobs } = await extractBlobs(payload)
    expect(blobs.size).toBe(2)

    const restored = rehydrateBlobs<typeof payload>(serialized, blobs)
    expect(restored.a).toEqual(new Uint8Array([10, 20, 30]))
    expect(restored.b).toEqual(new Uint8Array([10, 20, 30]))
    expect(restored.a).not.toBe(restored.b)
    expect(restored.nested.list[0]).toEqual(new Uint8Array([1, 2]))

    restored.a[0] = 99
    expect(rehydrateBlobs<typeof payload>(serialized, blobs).a[0]).toBe(10)
  })

  it('throws when a referenced blob is missing during rehydration', () => {
    expect(() => rehydrateBlobs({ __blob: 'deadbeef00112233' }, new Map())).toThrow('Missing stored asset (deadbeef)')
  })

  it('strips plaintext passwords from protect and insertDocument commands', () => {
    const protect = sanitizeCommandForHistory({
      kind: 'protect',
      userPassword: 'secret',
      ownerPassword: 'owner',
      permissions: { print: true, printFaithful: true, modify: false, copy: false, annotate: false, fillForms: false, assemble: false },
      entropy: new Uint8Array([1, 2, 3]),
    })
    expect(protect).toMatchObject({ kind: 'protect', userPassword: '', ownerPassword: '', entropy: new Uint8Array(0) })

    const inserted = sanitizeCommandForHistory({
      kind: 'insertDocument',
      bytes: new Uint8Array([1, 2]),
      password: 'doc-password',
      before: null,
    })
    expect(inserted).toMatchObject({ kind: 'insertDocument', password: '' })
  })

  it('classifies commitEdit from its preview prelude and marks protect as nonReplayable', () => {
    const editPreview: Command = {
      kind: 'previewEdit',
      pageId: '3-0',
      line: 0,
      draft: { clusters: ['a'], caret: 1, dx: 0, dy: 0, width: null, styles: [], selection: null },
    }
    expect(classifyCommand({ kind: 'commitEdit', uiState: '' }, [editPreview])).toEqual({
      label: 'Edit text',
      category: 'text',
      pageIds: ['3-0'],
    })

    const newTextPreview: Command = {
      kind: 'previewNewText',
      pageId: '4-0',
      draft: { x: 10, y: 20, text: 'hi', caret: 2, selection: null, family: 'sans', catalog: null, bold: false, italic: false, size: 12, color: [0, 0, 0] },
    }
    expect(classifyCommand({ kind: 'commitEdit', uiState: '' }, [newTextPreview])).toEqual({
      label: 'Add text',
      category: 'text',
      pageIds: ['4-0'],
    })

    const protect = classifyCommand({
      kind: 'protect',
      userPassword: '',
      ownerPassword: '',
      permissions: { print: true, printFaithful: true, modify: true, copy: true, annotate: true, fillForms: true, assemble: true },
      entropy: new Uint8Array(0),
    })
    expect(protect?.nonReplayable).toBe(true)
    expect(classifyCommand({ kind: 'saveWithPieceInfo', optimize: false, lastModified: '', fingerprint: '', historyJson: new Uint8Array(), originalPdf: new Uint8Array(), blobs: [] })).toBeNull()
  })

  it('migrates legacy v1 linear history into a single Main branch', () => {
    const migrated = normalizeHistory({
      version: 1,
      activeIndex: 0,
      entries: [
        { id: 'e1', label: 'Rotate', category: 'page', timestamp: 10, enabled: true, pageIds: ['3-0'], prelude: [], command: { kind: 'rotatePages', pageIds: ['3-0'], quarterTurns: 1 }, blobHashes: [] },
        { id: 'e2', label: 'Note', category: 'comment', timestamp: 20, enabled: false, pageIds: ['3-0'], prelude: [], command: { kind: 'deleteComment', pageId: '3-0', commentId: 'c1' }, blobHashes: ['h1'] },
      ],
      fonts: [{ key: 'Inter', blob: 'f1' }],
    })
    expect(migrated.version).toBe(2)
    expect(migrated.headId).toBe('e1')
    expect(migrated.branches[MAIN_BRANCH_ID].tipId).toBe('e2')
    expect(migrated.nodes.e1.parentId).toBeNull()
    expect(migrated.nodes.e2.parentId).toBe('e1')
    expect(migrated.fonts).toEqual([{ key: 'Inter', blob: 'f1' }])
  })

  it('forks a new branch when editing from an earlier node or from baseline with existing children', () => {
    let h = emptyHistory()
    h = appendNode(h, draft('a', 'Step A', 1, ['b1'])).history
    h = appendNode(h, draft('b', 'Step B', 2, ['b2'])).history
    expect(Object.keys(h.branches)).toEqual([MAIN_BRANCH_ID])

    // Go back to A and edit -> forks Branch 2!
    const forked = appendNode({ ...h, headId: 'a' }, draft('c', 'Step C', 3, ['b3']))
    expect(forked.forked).toBe(true)
    expect(forked.node.parentId).toBe('a')
    expect(forked.history.branches['branch-2']).toMatchObject({ name: 'Branch 2', tipId: 'c' })
    expect(forked.history.nodes.b).toBeDefined()

    // Go back to baseline (null) and edit -> forks Branch 3!
    const fromRoot = appendNode({ ...forked.history, headId: null }, draft('d', 'Step D', 4, ['b4']))
    expect(fromRoot.forked).toBe(true)
    expect(fromRoot.node.parentId).toBeNull()
    expect(fromRoot.history.branches['branch-3']).toMatchObject({ name: 'Branch 3', tipId: 'd' })

    // Garbage-collecting blobs excludes deleted branches.
    const pruned = deleteSubtree(fromRoot.history, 'c').history
    expect(allReferencedBlobHashes(pruned)).toEqual(['b1', 'b2', 'b4'])
  })

  it('splices single nodes and skips disabled steps when navigating undo/redo', () => {
    let h = emptyHistory()
    h = appendNode(h, draft('a', 'A', 1, [], true)).history
    h = appendNode(h, draft('b', 'B', 2, [], false)).history
    h = appendNode(h, draft('c', 'C', 3, [], true)).history
    expect(previousEnabledOnPath(h.nodes, 'c')).toBe('b')
    expect(previousEnabledOnPath(h.nodes, 'b')).toBeNull()
    expect(nextEnabledChild(h.nodes, 'a', MAIN_BRANCH_ID)).toBe('c')
    expect(canReplayUndo(h.nodes, 'b')).toBe(true)

    const spliced = spliceDeleteNode(h, 'b').history
    expect(spliced.nodes.b).toBeUndefined()
    expect(spliced.nodes.c.parentId).toBe('a')
    expect(pathToNode(spliced.nodes, 'c').map((node) => node.id)).toEqual(['a', 'c'])
  })

  it('detects downloadable image/svg/signature assets and image magic bytes', () => {
    expect(detectAssetFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toEqual({ ext: 'png', mime: 'image/png' })
    expect(detectAssetFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ ext: 'jpg', mime: 'image/jpeg' })
    expect(detectAssetFormat(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toEqual({ ext: 'webp', mime: 'image/webp' })

    const imgNode = {
      ...draft('n1', 'Replace image', 1, ['hash1']),
      parentId: null,
      branchId: MAIN_BRANCH_ID,
      command: { kind: 'replaceImage', pageId: '3-0', index: 0, bytes: { __blob: 'hash1' } },
    }
    expect(downloadableAssetOf(imgNode)).toEqual({ kind: 'blob', hash: 'hash1', baseName: 'replaceImage-n1' })

    const svgNode = {
      ...draft('n2', 'Insert SVG', 2),
      parentId: null,
      branchId: MAIN_BRANCH_ID,
      command: { kind: 'insertSvg', pageId: '3-0', svg: '<svg/>', x: 0, y: 0 },
    }
    expect(downloadableAssetOf(svgNode)).toEqual({ kind: 'svg', content: '<svg/>', filename: 'vector-n2.svg' })
  })
})
