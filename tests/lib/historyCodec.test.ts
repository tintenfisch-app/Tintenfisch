import { describe, expect, it } from 'vitest'
import {
  canReplayStepBack,
  classifyCommand,
  extractBlobs,
  nextEnabledIndex,
  previousEnabledIndex,
  rehydrateBlobs,
  sanitizeCommandForHistory,
  type HistoryEntry,
} from '@/lib/historyCodec.ts'
import type { Command } from '@/types/protocol.ts'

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

    // Mutating restored bytes does not corrupt stored blob cache.
    restored.a[0] = 99
    const restoredAgain = rehydrateBlobs<typeof payload>(serialized, blobs)
    expect(restoredAgain.a[0]).toBe(10)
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
    expect(classifyCommand({ kind: 'renderTile', pageId: '3-0', scale: 1, x: 0, y: 0, width: 10, height: 10 })).toBeNull()
  })

  it('computes previous/next enabled indices skipping disabled entries', () => {
    const entry = (enabled: boolean): HistoryEntry => ({
      id: Math.random().toString(),
      label: 'Step',
      category: 'page',
      timestamp: 1,
      enabled,
      pageIds: [],
      prelude: [],
      command: { kind: 'rotatePages', pageIds: ['3-0'], quarterTurns: 1 },
      blobHashes: [],
    })
    const entries = [entry(true), entry(false), entry(true), entry(false)]
    expect(previousEnabledIndex(entries, 2)).toBe(0)
    expect(previousEnabledIndex(entries, 0)).toBe(-1)
    expect(nextEnabledIndex(entries, 0)).toBe(2)
    expect(nextEnabledIndex(entries, 2)).toBeNull()
    expect(canReplayStepBack(entries, 1)).toBe(true)
    expect(canReplayStepBack([entry(false)], 0)).toBe(false)
  })
})
