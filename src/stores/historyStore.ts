import { create } from 'zustand'
import {
  allReferencedBlobHashes,
  appendNode,
  canReplayUndo,
  classifyCommand,
  cloneValue,
  deleteSubtree,
  detectAssetFormat,
  dirtyPagesOfResult,
  downloadableAssetOf,
  emptyHistory,
  extractBlobs,
  hashBytes,
  isHistoryCandidate,
  MAIN_BRANCH_ID,
  nextEnabledChild,
  normalizeHistory,
  pathToNode,
  previousEnabledOnPath,
  rehydrateBlobs,
  sanitizeCommandForHistory,
  spliceDeleteNode,
  type HistoryBranch,
  type HistoryNode,
  type MoveSectionMeta,
  type SerializedFontReplacement,
  type StoredHistory,
} from '@/lib/historyCodec.ts'
import { pdfDate } from '@/lib/pdfDate.ts'
import { sectionIdsForPageIds, splitCommandForSection } from '@/lib/sections.ts'
import { documentLibrary, type HistoryBlob, type HistorySave } from '@/services/DocumentLibrary.ts'
import { engine } from '@/services/EngineClient.ts'
import { FileDownload } from '@/services/FileDownload.ts'
import { BACKGROUND_MAX_IMAGE_SIDE, compressToAvifArchive, ensurePdfImageBytes } from '@/services/imageCompressor.ts'
import { useDigitalSignatureStore } from '@/stores/digitalSignatureStore.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { useLinksStore } from '@/stores/linksStore.ts'
import { useObjectSelectionStore } from '@/stores/objectSelectionStore.ts'
import { useProtectionStore } from '@/stores/protectionStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'
import { useThemesStore } from '@/stores/themesStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
import type { Command, DocumentChange, PageSummary, PieceInfoBlobPayload, PieceInfoMeta } from '@/types/protocol.ts'

export interface HistoryConflict {
  action: string
  nodeId: string
  nodeLabel: string
  message: string
  previous: StoredHistory
  pending: StoredHistory
}

export interface PieceInfoMismatch {
  documentId: string
  lastModified: string
  embeddedFingerprint: string
  visibleFingerprint: string
}

interface PendingSectionMeta {
  sectionIds: string[]
  moveMeta?: MoveSectionMeta
  extraBlobHashes?: string[]
}

interface PendingCapture {
  kind: 'edit' | 'font' | 'unlock'
  command: Command
  prelude: Command[]
  documentId: string
  timestamp: number
  sectionMeta?: PendingSectionMeta
}

interface HistoryStore {
  documentId: string | null
  nodes: Record<string, HistoryNode>
  branches: Record<string, HistoryBranch>
  headId: string | null
  fonts: SerializedFontReplacement[]
  nextBranchNumber: number
  replaying: boolean
  clearing: boolean
  notice: string | null
  conflict: HistoryConflict | null
  pieceInfoMismatch: PieceInfoMismatch | null
  sectionFilter: string | null
  version: number
  hasHistory(): boolean
  canUndo(): boolean
  canRedo(): boolean
  snapshot(): StoredHistory
  setSectionFilter(sectionId: string | null): void
  setPendingSectionMeta(meta: PendingSectionMeta | null): void
  cacheBlobs(blobs: readonly HistoryBlob[]): void
  loadOriginalBytesForExport(): Promise<Uint8Array | null>
  loadBlobsForExport(hashes: readonly string[]): Promise<Map<string, Uint8Array>>
  attach(documentId: string | null, originalBytes: Uint8Array | null, stored: StoredHistory | null): void
  setSessionPassword(password: string | null): void
  detach(): void
  prepareSave(): Promise<(HistorySave & { version: number; hashes: string[] }) | undefined>
  markSaved(savedVersion: number, savedHashes?: readonly string[]): void
  saveWithEmbeddedHistory(optimize?: boolean): Promise<Uint8Array>
  exportCleanCopy(optimize?: boolean): Promise<Uint8Array>
  inspectPieceInfoOnOpen(documentId: string, hasLocalHistory: boolean): Promise<boolean>
  acceptEmbeddedHistoryAfterMismatch(): Promise<void>
  dismissMismatchKeepVisible(): Promise<void>
  recordMutation(command: Command, prelude: Command[], result?: unknown, timestamp?: number): Promise<void>
  checkout(nodeId: string | null): Promise<void>
  checkoutInSection(nodeId: string | null, sectionId: string): Promise<void>
  jumpToOriginal(): Promise<void>
  revertSectionToOriginal(sectionId: string): Promise<void>
  toggleNode(id: string): Promise<void>
  toggleNodeScoped(id: string, sectionId: string, scope: 'section' | 'all'): Promise<void>
  deleteNode(id: string): Promise<void>
  deleteNodeScoped(id: string, sectionId: string, scope: 'section' | 'all'): Promise<void>
  deleteBranchSubtree(id: string): Promise<void>
  renameBranch(branchId: string, name: string): void
  downloadAsset(nodeId: string): Promise<void>
  clearHistory(): Promise<void>
  clearSectionHistory(sectionId: string): Promise<void>
  clearHistoryWithCurrentBaseline(onDone?: () => void): Promise<number | null>
  revertConflict(): Promise<void>
  dropConflict(): Promise<void>
  undo(): Promise<DocumentChange | null>
  redo(): Promise<DocumentChange | null>
  onHistoryChanged(listener: () => void): () => void
}

const NON_REPLAYABLE_ERROR = 'This step cannot be replayed automatically because sensitive data (such as passwords) is not stored.'

let afterReplaySaveHook: (() => Promise<void>) | null = null
let onBaselineResetHook: ((modified: number) => void) | null = null

export function registerHistoryHooks(hooks: { afterReplaySave?: () => Promise<void>; onBaselineReset?: (modified: number) => void }) {
  afterReplaySaveHook = hooks.afterReplaySave ?? null
  onBaselineResetHook = hooks.onBaselineReset ?? null
}

async function rgbaToPng(width: number, height: number, rgba: Uint8Array): Promise<Uint8Array> {
  if (typeof document === 'undefined') return rgba.slice()
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return rgba.slice()
  const pixels = new Uint8ClampedArray(rgba.byteLength)
  pixels.set(rgba)
  ctx.putImageData(new ImageData(pixels, width, height), 0, 0)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) return rgba.slice()
  return new Uint8Array(await blob.arrayBuffer())
}

export const useHistoryStore = create<HistoryStore>()((set, get) => {
  let originalBytes: Uint8Array | null = null
  let sessionPassword: string | null = null
  let lastPreview: Command | null = null
  let lastBranchId: string | null = null
  let wasmUndoDepth = 0
  let wasmRedoDepth = 0
  let pendingSectionMeta: PendingSectionMeta | null = null
  let encodingQueue: Promise<void> = Promise.resolve()
  const blobCache = new Map<string, Uint8Array>()
  const pendingBlobs = new Map<string, { bytes: Uint8Array; version: number }>()
  const historyListeners = new Set<() => void>()

  const notifyHistoryChanged = () => {
    historyListeners.forEach((listener) => listener())
  }

  const buildSnapshot = (): StoredHistory => {
    const { headId, branches, nodes, fonts, nextBranchNumber } = get()
    return {
      version: 2,
      headId,
      branches: cloneValue(branches),
      nodes: cloneValue(nodes),
      fonts: cloneValue(fonts),
      nextBranchNumber,
    }
  }

  const bump = (patch: Partial<HistoryStore>): number => {
    const nextVersion = get().version + 1
    set({ ...patch, version: nextVersion })
    notifyHistoryChanged()
    return nextVersion
  }

  const syncSectionsAfterHistoryChange = (targetHeadId: string | null, nodes: Readonly<Record<string, HistoryNode>>, direction: 'undo' | 'redo' | 'replay', previousHeadId?: string | null) => {
    const sectionsStore = useSectionsStore.getState()
    if (!sectionsStore.isMulti()) return
    if (direction === 'undo' && previousHeadId) {
      const undone = nodes[previousHeadId]
      if (undone?.moveMeta?.sectionsBefore) {
        sectionsStore.applySectionPageSnapshot(undone.moveMeta.sectionsBefore)
        return
      }
    }
    if ((direction === 'redo' || direction === 'replay') && targetHeadId) {
      const applied = nodes[targetHeadId]
      if (applied?.moveMeta?.sectionsAfter) {
        sectionsStore.applySectionPageSnapshot(applied.moveMeta.sectionsAfter)
        return
      }
    }
    if (direction === 'replay') {
      // Find the most recent enabled moveMeta on the active path.
      const path = pathToNode(nodes, targetHeadId)
      for (let i = path.length - 1; i >= 0; i--) {
        const node = path[i]
        if (node.enabled && node.moveMeta?.sectionsAfter) {
          sectionsStore.applySectionPageSnapshot(node.moveMeta.sectionsAfter)
          return
        }
        if (!node.enabled && node.moveMeta?.sectionsBefore) {
          sectionsStore.applySectionPageSnapshot(node.moveMeta.sectionsBefore)
          return
        }
      }
    }
  }

  const refreshAllStores = async (beforePages: PageSummary[], afterPages: PageSummary[]) => {
    const documents = useDocumentStore.getState()
    const touched = new Set<string>([...beforePages.map((page) => page.id), ...afterPages.map((page) => page.id)])
    documents.replacePages(afterPages)
    documents.touchPages(touched)
    documents.markChanged()
    useImagesStore.getState().reset()
    useVectorsStore.getState().clear()
    useLinksStore.getState().reset()
    useObjectSelectionStore.getState().clearAll()
    await Promise.allSettled([
      useThemesStore.getState().refresh(),
      useProtectionStore.getState().reload(),
      useDigitalSignatureStore.getState().reload(),
    ])
  }

  const loadOriginal = async (): Promise<Uint8Array> => {
    if (originalBytes) return originalBytes.slice()
    const docId = get().documentId
    if (!docId) throw new Error('No document is open.')
    const loaded = await documentLibrary.getOriginal(docId)
    if (!loaded) throw new Error('Original document bytes are missing.')
    originalBytes = loaded
    return loaded.slice()
  }

  const ensureHashes = async (hashes: readonly string[]): Promise<void> => {
    const needed = [...new Set(hashes)].filter((hash) => !blobCache.has(hash))
    if (needed.length === 0) return
    const loaded = await documentLibrary.getBlobs(needed)
    for (const [hash, bytes] of loaded) blobCache.set(hash, bytes)
  }

  const replayTo = async (next: StoredHistory, previous: StoredHistory, action: string): Promise<boolean> => {
    const docId = get().documentId
    if (!docId) return false
    const beforeDoc = useDocumentStore.getState().document
    const beforePages = beforeDoc.phase === 'ready' ? beforeDoc.pages : []
    set({ replaying: true, notice: null, conflict: null })
    try {
      await encodingQueue
      const baseBytes = await loadOriginal()
      const path = pathToNode(next.nodes, next.headId)
      const neededHashes = new Set<string>()
      for (const font of next.fonts) neededHashes.add(font.blob)
      for (const node of path) {
        for (const hash of node.blobHashes) neededHashes.add(hash)
      }
      await ensureHashes([...neededHashes])

      const opening = await engine.request({ kind: 'open', bytes: baseBytes.slice() })
      if (opening.status === 'locked') {
        if (sessionPassword === null) throw new Error('Original PDF is password-protected; unlock password is not available in this session.')
        const unlocked = await engine.request({ kind: 'unlock', password: sessionPassword })
        if (unlocked.status === 'locked') throw new Error('Could not unlock original PDF during replay.')
      }

      for (const font of next.fonts) {
        const bytes = blobCache.get(font.blob)
        if (!bytes) continue
        await engine.request({ kind: 'registerFontReplacement', key: font.key, bytes: bytes.slice() })
      }

      let appliedEnabled = 0
      for (const node of path) {
        if (!node.enabled) continue
        if (node.nonReplayable) {
          set({
            replaying: false,
            conflict: {
              action,
              nodeId: node.id,
              nodeLabel: node.label,
              message: NON_REPLAYABLE_ERROR,
              previous,
              pending: next,
            },
          })
          return false
        }
        try {
          for (const rawPrelude of node.prelude) {
            const preludeCommand = rehydrateBlobs<Command>(rawPrelude, blobCache)
            await engine.request(preludeCommand)
          }
          const command = rehydrateBlobs<Command>(node.command, blobCache)
          if (
            command.kind === 'insertImage' ||
            command.kind === 'replaceImage' ||
            command.kind === 'replaceImagesMany' ||
            command.kind === 'setCustomBackground'
          ) {
            const maxSide = command.kind === 'setCustomBackground' ? BACKGROUND_MAX_IMAGE_SIDE : undefined
            command.bytes = await ensurePdfImageBytes(command.bytes, maxSide)
          }
          const replayResult = await engine.request(command)
          if (
            (command.kind === 'insertDocument' || command.kind === 'insertDocumentDetailed') &&
            typeof replayResult === 'object' &&
            replayResult !== null &&
            'status' in replayResult &&
            (replayResult as { status?: string }).status === 'locked'
          ) {
            throw new Error('Inserted PDF is password-protected; unlock password is not stored in history.')
          }
          appliedEnabled++
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          set({
            replaying: false,
            conflict: {
              action,
              nodeId: node.id,
              nodeLabel: node.label,
              message,
              previous,
              pending: next,
            },
          })
          return false
        }
      }

      const afterPages = await engine.request({ kind: 'pages' })
      wasmUndoDepth = appliedEnabled
      wasmRedoDepth = 0
      lastPreview = null
      lastBranchId = next.headId ? (next.nodes[next.headId]?.branchId ?? null) : null
      bump({
        nodes: next.nodes,
        branches: next.branches,
        headId: next.headId,
        fonts: next.fonts,
        nextBranchNumber: next.nextBranchNumber,
        replaying: false,
        conflict: null,
        notice: null,
      })
      syncSectionsAfterHistoryChange(next.headId, next.nodes, 'replay')
      await refreshAllStores(beforePages, afterPages)
      if (afterReplaySaveHook) await afterReplaySaveHook()
      return true
    } catch (error) {
      set({ replaying: false, notice: error instanceof Error ? error.message : String(error) })
      return false
    }
  }

  const hydrateEmbedded = async (docId: string, meta?: PieceInfoMeta | null): Promise<boolean> => {
    const resolvedMeta = meta ?? (await engine.request({ kind: 'readPieceInfoMeta' }))
    if (!resolvedMeta) return false
    const [historyBytes, origBytes] = await Promise.all([
      engine.request({ kind: 'readPieceInfoHistory' }),
      engine.request({ kind: 'readPieceInfoOriginal' }),
    ])
    if (!historyBytes || !origBytes) return false
    const parsed = normalizeHistory(JSON.parse(new TextDecoder().decode(historyBytes)))
    const blobs: HistoryBlob[] = []
    for (const hash of resolvedMeta.blobHashes) {
      const bytes = await engine.request({ kind: 'readPieceInfoBlob', hash })
      if (bytes) {
        blobs.push({ hash, bytes: bytes.slice() })
        blobCache.set(hash, bytes.slice())
      }
    }
    await documentLibrary.hydrateFromPieceInfo(docId, origBytes, parsed, blobs)
    get().attach(docId, origBytes, parsed)
    // Populate blob cache after attach (which clears the cache).
    for (const blob of blobs) blobCache.set(blob.hash, blob.bytes.slice())
    if (resolvedMeta.hasSections) {
      const sectionsJson = await engine.request({ kind: 'readPieceInfoSections' })
      if (sectionsJson) {
        await useSectionsStore.getState().hydrateFromPieceInfo(docId, sectionsJson, (sectionId) =>
          engine.request({ kind: 'readPieceInfoSectionOriginal', sectionId }),
        )
      }
    }
    return true
  }

  const enqueueRecord = async (
    command: Command,
    prelude: Command[],
    result: unknown,
    timestamp: number,
    sectionMeta?: PendingSectionMeta,
  ) => {
    const docId = get().documentId
    if (!docId || get().replaying || get().conflict) return
    const descriptor = classifyCommand(command, prelude)
    if (!descriptor) return

    const sanitized = sanitizeCommandForHistory(command)
    if (
      sanitized.kind === 'insertImage' ||
      sanitized.kind === 'replaceImage' ||
      sanitized.kind === 'replaceImagesMany' ||
      sanitized.kind === 'setCustomBackground'
    ) {
      const maxSide = sanitized.kind === 'setCustomBackground' ? BACKGROUND_MAX_IMAGE_SIDE : undefined
      sanitized.bytes = await compressToAvifArchive(sanitized.bytes, maxSide)
    }
    const clonedPrelude = prelude.map((item) => sanitizeCommandForHistory(item))
    const blobs = new Map<string, Uint8Array>()
    const serializedPrelude: unknown[] = []
    for (const item of clonedPrelude) {
      serializedPrelude.push((await extractBlobs(item, blobs)).serialized)
    }
    const serializedCommand = (await extractBlobs(sanitized, blobs)).serialized
    if (docId !== get().documentId) return

    const nextVersion = get().version + 1
    for (const [hash, bytes] of blobs) {
      blobCache.set(hash, bytes)
      pendingBlobs.set(hash, { bytes, version: nextVersion })
    }

    const resultPages = dirtyPagesOfResult(result)
    const pageIds = [...new Set([...descriptor.pageIds, ...resultPages])]
    const currentSections = useSectionsStore.getState().sections
    const sectionIds =
      sectionMeta?.sectionIds && sectionMeta.sectionIds.length > 0
        ? [...new Set(sectionMeta.sectionIds)]
        : currentSections.length >= 2
          ? sectionIdsForPageIds(currentSections, pageIds)
          : undefined
    const blobHashes = [...new Set([...blobs.keys(), ...(sectionMeta?.extraBlobHashes ?? [])])]
    const { history, node } = appendNode(buildSnapshot(), {
      id: crypto.randomUUID(),
      label: descriptor.label,
      category: descriptor.category,
      timestamp,
      enabled: true,
      pageIds,
      ...(sectionIds && sectionIds.length > 0 ? { sectionIds } : {}),
      ...(sectionMeta?.moveMeta ? { moveMeta: cloneValue(sectionMeta.moveMeta) } : {}),
      prelude: serializedPrelude,
      command: serializedCommand,
      blobHashes,
      ...(descriptor.nonReplayable ? { nonReplayable: true } : {}),
    })

    lastBranchId = node.branchId
    wasmUndoDepth += 1
    wasmRedoDepth = 0
    bump({
      nodes: history.nodes,
      branches: history.branches,
      headId: history.headId,
      nextBranchNumber: history.nextBranchNumber,
      notice: null,
    })
  }

  const enqueueFont = async (command: Extract<Command, { kind: 'registerFontReplacement' }>) => {
    const docId = get().documentId
    if (!docId || get().replaying) return
    const copy = command.bytes.slice()
    const hash = await hashBytes(copy)
    if (docId !== get().documentId) return
    const existing = get().fonts
    if (existing.some((item) => item.key === command.key && item.blob === hash)) return
    const nextVersion = get().version + 1
    blobCache.set(hash, copy)
    pendingBlobs.set(hash, { bytes: copy, version: nextVersion })
    bump({ fonts: [...existing, { key: command.key, blob: hash }] })
  }

  const applyDirectRevert = async (kind: 'undo' | 'redo'): Promise<DocumentChange | null> => {
    const change = await engine.request({ kind })
    const { nodes, headId } = get()
    if (kind === 'undo') {
      const previousHeadId = headId
      if (headId && nodes[headId]) lastBranchId = nodes[headId].branchId
      const nextHeadId = previousEnabledOnPath(nodes, headId)
      wasmUndoDepth = Math.max(0, wasmUndoDepth - 1)
      wasmRedoDepth += 1
      syncSectionsAfterHistoryChange(nextHeadId, nodes, 'undo', previousHeadId)
      bump({ headId: nextHeadId })
    } else {
      const nextHeadId = nextEnabledChild(nodes, headId, lastBranchId)
      if (nextHeadId) {
        lastBranchId = nodes[nextHeadId]?.branchId ?? lastBranchId
        wasmUndoDepth += 1
        wasmRedoDepth = Math.max(0, wasmRedoDepth - 1)
        syncSectionsAfterHistoryChange(nextHeadId, nodes, 'redo', headId)
        bump({ headId: nextHeadId })
      }
    }
    return change
  }

  const replayRevert = async (kind: 'undo' | 'redo'): Promise<DocumentChange | null> => {
    const previous = buildSnapshot()
    if (kind === 'undo') {
      if (!previous.headId) return null
      lastBranchId = previous.nodes[previous.headId]?.branchId ?? lastBranchId
      const target = previousEnabledOnPath(previous.nodes, previous.headId)
      const ok = await replayTo({ ...previous, headId: target }, previous, 'undoing')
      if (!ok) return null
    } else {
      const target = nextEnabledChild(previous.nodes, previous.headId, lastBranchId)
      if (!target) return null
      const ok = await replayTo({ ...previous, headId: target }, previous, 'redoing')
      if (!ok) return null
    }
    const doc = useDocumentStore.getState().document
    return { dirtyPages: doc.phase === 'ready' ? doc.pages.map((page) => page.id) : [], uiState: null }
  }

  engine.observeCommands({
    capture(command) {
      if (command.kind === 'unlock') {
        const docId = get().documentId
        if (!docId) return undefined
        return {
          kind: 'unlock',
          command: cloneValue(command),
          prelude: [],
          documentId: docId,
          timestamp: Date.now(),
        } satisfies PendingCapture
      }
      const docId = get().documentId
      if (!docId || get().replaying || get().conflict) return undefined
      if (command.kind === 'previewEdit' || command.kind === 'previewNewText') {
        lastPreview = cloneValue(command)
        return undefined
      }
      if (command.kind === 'cancelEdit') {
        lastPreview = null
        return undefined
      }
      if (command.kind === 'registerFontReplacement') {
        return {
          kind: 'font',
          command: cloneValue(command),
          prelude: [],
          documentId: docId,
          timestamp: Date.now(),
        } satisfies PendingCapture
      }
      if (!isHistoryCandidate(command) || command.kind === 'undo' || command.kind === 'redo') return undefined
      const prelude = command.kind === 'commitEdit' && lastPreview ? [lastPreview] : []
      if (command.kind === 'commitEdit') lastPreview = null
      const sectionMeta = pendingSectionMeta ?? undefined
      pendingSectionMeta = null
      return {
        kind: 'edit',
        command: sanitizeCommandForHistory(command),
        prelude,
        documentId: docId,
        timestamp: Date.now(),
        ...(sectionMeta ? { sectionMeta } : {}),
      } satisfies PendingCapture
    },

    settled(token, outcome) {
      const captured = token as PendingCapture
      if (!outcome.ok) return
      if (captured.kind === 'unlock') {
        const result = outcome.result as { status?: string } | undefined
        if (captured.documentId === get().documentId && result?.status === 'opened' && captured.command.kind === 'unlock') {
          sessionPassword = captured.command.password
        }
        return
      }
      if (captured.documentId !== get().documentId || get().replaying || get().conflict) return
      if (captured.kind === 'font') {
        encodingQueue = encodingQueue.then(() => enqueueFont(captured.command as Extract<Command, { kind: 'registerFontReplacement' }>))
        return
      }
      if (outcome.afterRevision === outcome.beforeRevision && captured.command.kind !== 'protect' && captured.command.kind !== 'unprotect') {
        return
      }
      encodingQueue = encodingQueue.then(() =>
        enqueueRecord(captured.command, captured.prelude, outcome.result, captured.timestamp, captured.sectionMeta),
      )
    },
  })

  const empty = emptyHistory()

  return {
    documentId: null,
    nodes: empty.nodes,
    branches: empty.branches,
    headId: null,
    fonts: [],
    nextBranchNumber: empty.nextBranchNumber,
    replaying: false,
    clearing: false,
    notice: null,
    conflict: null,
    pieceInfoMismatch: null,
    sectionFilter: null,
    version: 0,

    hasHistory() {
      return Object.keys(get().nodes).length > 0
    },

    canUndo() {
      return wasmUndoDepth > 0 || canReplayUndo(get().nodes, get().headId)
    },

    canRedo() {
      return wasmRedoDepth > 0 || nextEnabledChild(get().nodes, get().headId, lastBranchId) !== null
    },

    snapshot: buildSnapshot,

    setSectionFilter(sectionId) {
      set({ sectionFilter: sectionId })
    },

    setPendingSectionMeta(meta) {
      pendingSectionMeta = meta
    },

    cacheBlobs(blobs) {
      for (const blob of blobs) {
        blobCache.set(blob.hash, blob.bytes.slice())
        pendingBlobs.set(blob.hash, { bytes: blob.bytes.slice(), version: get().version })
      }
    },

    async loadOriginalBytesForExport() {
      try {
        return await loadOriginal()
      } catch {
        return null
      }
    },

    async loadBlobsForExport(hashes) {
      await ensureHashes(hashes)
      const out = new Map<string, Uint8Array>()
      for (const hash of hashes) {
        const found = blobCache.get(hash)
        if (found) out.set(hash, found.slice())
      }
      return out
    },

    attach(documentId, original, stored) {
      originalBytes = original ? original.slice() : null
      sessionPassword = null
      lastPreview = null
      lastBranchId = null
      wasmUndoDepth = 0
      wasmRedoDepth = 0
      pendingBlobs.clear()
      blobCache.clear()
      const next = normalizeHistory(stored)
      lastBranchId = next.headId ? (next.nodes[next.headId]?.branchId ?? MAIN_BRANCH_ID) : MAIN_BRANCH_ID
      set({
        documentId,
        nodes: next.nodes,
        branches: next.branches,
        headId: next.headId,
        fonts: next.fonts,
        nextBranchNumber: next.nextBranchNumber,
        replaying: false,
        clearing: false,
        notice: null,
        conflict: null,
        pieceInfoMismatch: null,
        sectionFilter: null,
        version: 0,
      })
    },

    setSessionPassword(password) {
      sessionPassword = password
    },

    detach() {
      originalBytes = null
      sessionPassword = null
      lastPreview = null
      lastBranchId = null
      wasmUndoDepth = 0
      wasmRedoDepth = 0
      pendingBlobs.clear()
      blobCache.clear()
      const blank = emptyHistory()
      set({
        documentId: null,
        nodes: blank.nodes,
        branches: blank.branches,
        headId: null,
        fonts: [],
        nextBranchNumber: blank.nextBranchNumber,
        replaying: false,
        clearing: false,
        notice: null,
        conflict: null,
        pieceInfoMismatch: null,
        sectionFilter: null,
        version: 0,
      })
    },

    async prepareSave() {
      if (!get().documentId) return undefined
      await encodingQueue
      const version = get().version
      const blobs: HistoryBlob[] = []
      const hashes: string[] = []
      for (const [hash, entry] of pendingBlobs) {
        blobs.push({ hash, bytes: entry.bytes.slice() })
        hashes.push(hash)
      }
      return { history: buildSnapshot(), blobs, version, hashes }
    },

    markSaved(version, savedHashes) {
      if (!savedHashes) {
        for (const [hash, entry] of pendingBlobs) {
          if (entry.version <= version) pendingBlobs.delete(hash)
        }
        return
      }
      for (const hash of savedHashes) {
        const entry = pendingBlobs.get(hash)
        if (entry && entry.version <= version) pendingBlobs.delete(hash)
      }
    },

    async saveWithEmbeddedHistory(optimize = false) {
      const docId = get().documentId
      const sectionsState = useSectionsStore.getState()
      const isMulti = sectionsState.isMulti()
      if (!docId || (Object.keys(get().nodes).length === 0 && !isMulti)) {
        return useDocumentStore.getState().save(optimize)
      }
      await encodingQueue
      const signed = await engine.request({ kind: 'hasSignedFields' })
      if (signed) {
        return useDocumentStore.getState().save(optimize)
      }
      const snap = buildSnapshot()
      const liveHashes = [...new Set([...allReferencedBlobHashes(snap), ...(isMulti ? sectionsState.collectAllBlobHashes() : [])])]
      await ensureHashes(liveHashes)
      const baseBytes = await loadOriginal()
      const blobs: PieceInfoBlobPayload[] = []
      for (const hash of liveHashes) {
        const bytes = blobCache.get(hash)
        if (bytes) blobs.push({ hash, bytes: bytes.slice() })
      }
      const fingerprint = await engine.request({ kind: 'visibleFingerprint' })
      const historyJson = new TextEncoder().encode(JSON.stringify(snap))
      const sectionsJson = isMulti ? sectionsState.serializeMetadata() : null
      const sectionOriginals = isMulti ? sectionsState.collectSectionOriginals() : []
      return engine.request({
        kind: 'saveWithPieceInfo',
        optimize,
        lastModified: pdfDate(new Date()),
        fingerprint,
        historyJson,
        originalPdf: baseBytes,
        blobs,
        ...(sectionsJson ? { sectionsJson, sectionOriginals } : {}),
      })
    },

    async exportCleanCopy(optimize = false) {
      return engine.request({ kind: 'saveWithoutPieceInfo', optimize })
    },

    async inspectPieceInfoOnOpen(documentId, hasLocalHistory) {
      if (hasLocalHistory) return false
      try {
        const meta = await engine.request({ kind: 'readPieceInfoMeta' })
        if (!meta) return false
        const visibleFingerprint = await engine.request({ kind: 'visibleFingerprint' })
        if (meta.fingerprint && visibleFingerprint !== meta.fingerprint) {
          set({
            pieceInfoMismatch: {
              documentId,
              lastModified: meta.lastModified,
              embeddedFingerprint: meta.fingerprint,
              visibleFingerprint,
            },
          })
          return false
        }
        return await hydrateEmbedded(documentId, meta)
      } catch (error) {
        set({ notice: `Embedded history could not be read: ${error instanceof Error ? error.message : String(error)}` })
        return false
      }
    },

    async acceptEmbeddedHistoryAfterMismatch() {
      const mismatch = get().pieceInfoMismatch
      if (!mismatch || get().replaying) return
      set({ pieceInfoMismatch: null, notice: null })
      try {
        const loaded = await hydrateEmbedded(mismatch.documentId)
        if (!loaded) return
        const snap = buildSnapshot()
        await replayTo(snap, snap, 'loading embedded history')
      } catch (error) {
        set({ notice: error instanceof Error ? error.message : String(error) })
      }
    },

    async dismissMismatchKeepVisible() {
      const mismatch = get().pieceInfoMismatch
      if (!mismatch) return
      set({ pieceInfoMismatch: null })
      await get().clearHistoryWithCurrentBaseline()
    },

    async recordMutation(command, prelude, result, timestamp = Date.now()) {
      await (encodingQueue = encodingQueue.then(() => enqueueRecord(command, prelude, result, timestamp)))
    },

    async checkout(nodeId) {
      if (get().replaying || get().conflict) return
      const previous = buildSnapshot()
      if (nodeId !== null && !previous.nodes[nodeId]) return
      if (nodeId === previous.headId) return
      const label = nodeId === null ? 'Original document' : previous.nodes[nodeId].label
      await replayTo({ ...previous, headId: nodeId }, previous, `switching to "${label}"`)
    },

    async jumpToOriginal() {
      await get().checkout(null)
    },

    async checkoutInSection(nodeId, sectionId) {
      if (get().replaying || get().conflict) return
      const previous = buildSnapshot()
      const sections = useSectionsStore.getState().sections
      const otherPages = new Set(sections.filter((s) => s.id !== sectionId).flatMap((s) => s.pageIds))
      const sectionPages = new Set(sections.find((s) => s.id === sectionId)?.pageIds ?? [])
      const targetPath = nodeId === null ? new Set<string>() : new Set(pathToNode(previous.nodes, nodeId).map((n) => n.id))
      const activePath = pathToNode(previous.nodes, previous.headId)

      const nextNodes = cloneValue(previous.nodes)
      for (const node of activePath) {
        const tagged = node.sectionIds ?? []
        const touchesThis = tagged.length > 0 ? tagged.includes(sectionId) : node.pageIds.some((p) => sectionPages.has(p))
        if (!touchesThis) continue
        const touchesOther = tagged.length > 0 ? tagged.some((id) => id !== sectionId) : node.pageIds.some((p) => otherPages.has(p))
        const shouldEnable = targetPath.has(node.id)
        if (!touchesOther) {
          nextNodes[node.id] = { ...nextNodes[node.id], enabled: shouldEnable }
        } else if (!shouldEnable) {
          // Shared step excluded for this section only: keep only targets in other sections.
          const stripped = splitCommandForSection(node.command as Command, otherPages)
          if (stripped) {
            nextNodes[node.id] = {
              ...nextNodes[node.id],
              command: stripped,
              pageIds: node.pageIds.filter((p) => otherPages.has(p)),
              sectionIds: tagged.filter((id) => id !== sectionId),
            }
          }
        }
      }
      await replayTo({ ...previous, nodes: nextNodes }, previous, `reverting section to "${nodeId ? previous.nodes[nodeId]?.label : 'Original'}"`)
    },

    async revertSectionToOriginal(sectionId) {
      await get().checkoutInSection(null, sectionId)
    },

    async toggleNodeScoped(id, sectionId, scope) {
      if (scope === 'all') {
        await get().toggleNode(id)
        return
      }
      if (get().replaying || get().conflict) return
      const previous = buildSnapshot()
      const target = previous.nodes[id]
      if (!target) return
      const sections = useSectionsStore.getState().sections
      const otherPages = new Set(sections.filter((s) => s.id !== sectionId).flatMap((s) => s.pageIds))
      const stripped = splitCommandForSection(target.command as Command, otherPages)
      if (!stripped) {
        await get().toggleNode(id)
        return
      }
      const next: StoredHistory = {
        ...previous,
        nodes: {
          ...previous.nodes,
          [id]: {
            ...target,
            command: stripped,
            pageIds: target.pageIds.filter((p) => otherPages.has(p)),
            sectionIds: (target.sectionIds ?? []).filter((sid) => sid !== sectionId),
          },
        },
      }
      const onActivePath = pathToNode(previous.nodes, previous.headId).some((node) => node.id === id)
      if (!onActivePath) {
        bump({ nodes: next.nodes })
        return
      }
      await replayTo(next, previous, `removing "${target.label}" from this PDF`)
    },

    async deleteNodeScoped(id, sectionId, scope) {
      if (scope === 'all') {
        await get().deleteNode(id)
        return
      }
      await get().toggleNodeScoped(id, sectionId, 'section')
    },

    async clearSectionHistory(sectionId) {
      if (get().replaying || get().clearing) return
      const sectionsStore = useSectionsStore.getState()
      const section = sectionsStore.sections.find((s) => s.id === sectionId)
      if (!section) return
      set({ clearing: true, notice: null })
      try {
        await encodingQueue
        const extracted = await engine.request({ kind: 'extractPages', pageIds: section.pageIds })
        sectionsStore.markSectionBaselineReset(sectionId, extracted)
        // Strip section-only nodes referencing this section from live history metadata.
        const current = buildSnapshot()
        const nextNodes = cloneValue(current.nodes)
        for (const node of Object.values(nextNodes)) {
          if (node.sectionIds && node.sectionIds.includes(sectionId)) {
            const remaining = node.sectionIds.filter((sid) => sid !== sectionId)
            if (remaining.length === 0) {
              // Mark non-replayable snapshot reference so other sections' replay stays intact.
              node.sectionIds = []
            } else {
              node.sectionIds = remaining
            }
          }
        }
        bump({ nodes: nextNodes, clearing: false })
      } catch (error) {
        set({ clearing: false, notice: error instanceof Error ? error.message : String(error) })
      }
    },

    async toggleNode(id) {
      if (get().replaying || get().conflict) return
      const previous = buildSnapshot()
      const target = previous.nodes[id]
      if (!target) return
      const next: StoredHistory = {
        ...previous,
        nodes: {
          ...previous.nodes,
          [id]: { ...target, enabled: !target.enabled },
        },
      }
      const onActivePath = pathToNode(previous.nodes, previous.headId).some((node) => node.id === id)
      if (!onActivePath) {
        bump({ nodes: next.nodes })
        return
      }
      await replayTo(next, previous, `${target.enabled ? 'hiding' : 'showing'} "${target.label}"`)
    },

    async deleteNode(id) {
      if (get().replaying || get().conflict) return
      const previous = buildSnapshot()
      const target = previous.nodes[id]
      if (!target) return
      const { history: next } = spliceDeleteNode(previous, id)
      const onActivePath = pathToNode(previous.nodes, previous.headId).some((node) => node.id === id)
      if (!onActivePath) {
        bump({ nodes: next.nodes, branches: next.branches, headId: next.headId })
        return
      }
      await replayTo(next, previous, `deleting "${target.label}"`)
    },

    async deleteBranchSubtree(id) {
      if (get().replaying || get().conflict) return
      const previous = buildSnapshot()
      const target = previous.nodes[id]
      if (!target) return
      const { history: next } = deleteSubtree(previous, id)
      const headRemoved = previous.headId !== null && !next.nodes[previous.headId]
      if (!headRemoved) {
        bump({ nodes: next.nodes, branches: next.branches, headId: next.headId })
        return
      }
      await replayTo(next, previous, `deleting branch from "${target.label}"`)
    },

    renameBranch(branchId, name) {
      const trimmed = name.trim()
      if (!trimmed) return
      const existing = get().branches[branchId]
      if (!existing || existing.name === trimmed) return
      bump({
        branches: {
          ...get().branches,
          [branchId]: { ...existing, name: trimmed },
        },
      })
    },

    async downloadAsset(nodeId) {
      const node = get().nodes[nodeId]
      if (!node) return
      const asset = downloadableAssetOf(node)
      if (!asset) return
      try {
        if (asset.kind === 'svg') {
          await FileDownload.offer(asset.filename, new TextEncoder().encode(asset.content))
          return
        }
        await ensureHashes([asset.hash])
        const raw = blobCache.get(asset.hash)
        if (!raw) throw new Error('Stored asset bytes could not be found.')
        if (asset.kind === 'rgba') {
          const png = await rgbaToPng(asset.width, asset.height, raw)
          await FileDownload.offer(asset.filename, png)
          return
        }
        const { ext } = detectAssetFormat(raw)
        await FileDownload.offer(`${asset.baseName}.${ext}`, raw.slice())
      } catch (error) {
        set({ notice: error instanceof Error ? error.message : String(error) })
      }
    },

    async clearHistory() {
      await get().clearHistoryWithCurrentBaseline()
    },

    async clearHistoryWithCurrentBaseline(onDone) {
      const docId = get().documentId
      if (!docId || get().replaying || get().clearing) return null
      set({ clearing: true, notice: null })
      try {
        await encodingQueue
        const currentBytes = await engine.request({ kind: 'saveWithoutPieceInfo', optimize: false })
        const cleared = emptyHistory()
        const saved = await documentLibrary.resetBaseline(docId, currentBytes, cleared)
        if (!saved) throw new Error('Could not clear history right now.')
        originalBytes = currentBytes.slice()
        pendingBlobs.clear()
        wasmUndoDepth = 0
        wasmRedoDepth = 0
        lastPreview = null
        lastBranchId = MAIN_BRANCH_ID
        bump({
          nodes: cleared.nodes,
          branches: cleared.branches,
          headId: null,
          fonts: [],
          nextBranchNumber: cleared.nextBranchNumber,
          conflict: null,
          clearing: false,
          notice: null,
        })
        if (onBaselineResetHook) onBaselineResetHook(saved.modified)
        if (onDone) onDone()
        return saved.modified
      } catch (error) {
        set({ clearing: false, notice: error instanceof Error ? error.message : String(error) })
        return null
      }
    },

    async revertConflict() {
      const { conflict } = get()
      if (!conflict || get().replaying) return
      await replayTo(conflict.previous, conflict.previous, 'reverting')
    },

    async dropConflict() {
      const { conflict } = get()
      if (!conflict || get().replaying) return
      const { history: next } = spliceDeleteNode(conflict.pending, conflict.nodeId)
      await replayTo(next, conflict.previous, 'dropping conflicting edit')
    },

    async undo() {
      if (get().replaying || get().conflict) return null
      if (wasmUndoDepth > 0) return applyDirectRevert('undo')
      if (canReplayUndo(get().nodes, get().headId)) return replayRevert('undo')
      return applyDirectRevert('undo')
    },

    async redo() {
      if (get().replaying || get().conflict) return null
      if (wasmRedoDepth > 0) return applyDirectRevert('redo')
      if (nextEnabledChild(get().nodes, get().headId, lastBranchId) !== null) return replayRevert('redo')
      return applyDirectRevert('redo')
    },

    onHistoryChanged(listener) {
      historyListeners.add(listener)
      return () => historyListeners.delete(listener)
    },
  }
})
