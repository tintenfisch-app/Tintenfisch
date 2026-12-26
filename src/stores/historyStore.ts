import { create } from 'zustand'
import {
  canReplayStepBack,
  classifyCommand,
  cloneValue,
  dirtyPagesOfResult,
  emptyHistory,
  extractBlobs,
  hashBytes,
  isHistoryCandidate,
  nextEnabledIndex,
  previousEnabledIndex,
  rehydrateBlobs,
  sanitizeCommandForHistory,
  type HistoryEntry,
  type SerializedFontReplacement,
  type StoredHistory,
} from '@/lib/historyCodec.ts'
import { documentLibrary, type HistoryBlob, type HistorySave } from '@/services/DocumentLibrary.ts'
import { engine } from '@/services/EngineClient.ts'
import { useDigitalSignatureStore } from '@/stores/digitalSignatureStore.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { useLinksStore } from '@/stores/linksStore.ts'
import { useObjectSelectionStore } from '@/stores/objectSelectionStore.ts'
import { useProtectionStore } from '@/stores/protectionStore.ts'
import { useThemesStore } from '@/stores/themesStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
import type { Command, DocumentChange, PageSummary } from '@/types/protocol.ts'

export interface HistoryConflict {
  action: string
  entryId: string
  entryLabel: string
  entryIndex: number
  message: string
  previousEntries: HistoryEntry[]
  previousActiveIndex: number
  pendingEntries: HistoryEntry[]
  pendingActiveIndex: number
}

interface PendingCapture {
  kind: 'edit' | 'font' | 'unlock'
  command: Command
  prelude: Command[]
  documentId: string
  timestamp: number
}

interface HistoryStore {
  documentId: string | null
  entries: HistoryEntry[]
  activeIndex: number
  fonts: SerializedFontReplacement[]
  replaying: boolean
  clearing: boolean
  notice: string | null
  conflict: HistoryConflict | null
  version: number
  hasHistory(): boolean
  canUndo(): boolean
  canRedo(): boolean
  attach(documentId: string | null, originalBytes: Uint8Array | null, stored: StoredHistory | null): void
  setSessionPassword(password: string | null): void
  detach(): void
  prepareSave(): Promise<(HistorySave & { version: number; hashes: string[] }) | undefined>
  markSaved(savedVersion: number, savedHashes?: readonly string[]): void
  recordMutation(command: Command, prelude: Command[], result?: unknown, timestamp?: number): Promise<void>
  toggleEntry(id: string): Promise<void>
  deleteEntry(id: string): Promise<void>
  jumpTo(index: number): Promise<void>
  revertToOriginal(): Promise<void>
  clearHistory(): Promise<void>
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

export const useHistoryStore = create<HistoryStore>()((set, get) => {
  let originalBytes: Uint8Array | null = null
  let sessionPassword: string | null = null
  let lastPreview: Command | null = null
  let wasmUndoDepth = 0
  let wasmRedoDepth = 0
  let encodingQueue: Promise<void> = Promise.resolve()
  const blobCache = new Map<string, Uint8Array>()
  const pendingBlobs = new Map<string, { bytes: Uint8Array; version: number }>()
  const historyListeners = new Set<() => void>()

  const notifyHistoryChanged = () => {
    historyListeners.forEach((listener) => listener())
  }

  const snapshot = (): StoredHistory => {
    const { entries, activeIndex, fonts } = get()
    return {
      version: 1,
      activeIndex,
      entries: cloneValue(entries),
      fonts: cloneValue(fonts),
    }
  }

  const bump = (patch: Partial<HistoryStore>): number => {
    const nextVersion = get().version + 1
    set({ ...patch, version: nextVersion })
    notifyHistoryChanged()
    return nextVersion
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

  const ensureBlobs = async (entries: readonly HistoryEntry[], fonts: readonly SerializedFontReplacement[]): Promise<void> => {
    const needed = new Set<string>()
    for (const font of fonts) {
      if (!blobCache.has(font.blob)) needed.add(font.blob)
    }
    for (const entry of entries) {
      for (const hash of entry.blobHashes) {
        if (!blobCache.has(hash)) needed.add(hash)
      }
    }
    if (needed.size === 0) return
    const loaded = await documentLibrary.getBlobs([...needed])
    for (const [hash, bytes] of loaded) blobCache.set(hash, bytes)
  }

  const replayPlan = async (
    entries: HistoryEntry[],
    targetActiveIndex: number,
    previousEntries: HistoryEntry[],
    previousActiveIndex: number,
    action: string,
  ): Promise<boolean> => {
    const docId = get().documentId
    if (!docId) return false
    const clampedTarget = Math.min(targetActiveIndex, entries.length - 1)
    const beforeDoc = useDocumentStore.getState().document
    const beforePages = beforeDoc.phase === 'ready' ? beforeDoc.pages : []
    set({ replaying: true, notice: null, conflict: null })
    try {
      await encodingQueue
      const baseBytes = await loadOriginal()
      const activeFonts = get().fonts
      const stepsToRun = entries.slice(0, clampedTarget + 1)
      await ensureBlobs(stepsToRun, activeFonts)

      const opening = await engine.request({ kind: 'open', bytes: baseBytes.slice() })
      if (opening.status === 'locked') {
        if (sessionPassword === null) throw new Error('Original PDF is password-protected; unlock password is not available in this session.')
        const unlocked = await engine.request({ kind: 'unlock', password: sessionPassword })
        if (unlocked.status === 'locked') throw new Error('Could not unlock original PDF during replay.')
      }

      for (const font of activeFonts) {
        const bytes = blobCache.get(font.blob)
        if (!bytes) continue
        await engine.request({ kind: 'registerFontReplacement', key: font.key, bytes: bytes.slice() })
      }

      let appliedEnabled = 0
      for (let index = 0; index <= clampedTarget; index++) {
        const entry = entries[index]
        if (!entry.enabled) continue
        if (entry.nonReplayable) {
          set({
            replaying: false,
            conflict: {
              action,
              entryId: entry.id,
              entryLabel: entry.label,
              entryIndex: index,
              message: NON_REPLAYABLE_ERROR,
              previousEntries,
              previousActiveIndex,
              pendingEntries: entries,
              pendingActiveIndex: clampedTarget,
            },
          })
          return false
        }
        try {
          for (const rawPrelude of entry.prelude) {
            const preludeCommand = rehydrateBlobs<Command>(rawPrelude, blobCache)
            await engine.request(preludeCommand)
          }
          const command = rehydrateBlobs<Command>(entry.command, blobCache)
          await engine.request(command)
          appliedEnabled++
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          set({
            replaying: false,
            conflict: {
              action,
              entryId: entry.id,
              entryLabel: entry.label,
              entryIndex: index,
              message,
              previousEntries,
              previousActiveIndex,
              pendingEntries: entries,
              pendingActiveIndex: clampedTarget,
            },
          })
          return false
        }
      }

      const afterPages = await engine.request({ kind: 'pages' })
      wasmUndoDepth = appliedEnabled
      wasmRedoDepth = 0
      lastPreview = null
      bump({ entries, activeIndex: clampedTarget, replaying: false, conflict: null, notice: null })
      await refreshAllStores(beforePages, afterPages)
      if (afterReplaySaveHook) await afterReplaySaveHook()
      return true
    } catch (error) {
      set({ replaying: false, notice: error instanceof Error ? error.message : String(error) })
      return false
    }
  }

  const enqueueRecord = async (command: Command, prelude: Command[], result: unknown, timestamp: number) => {
    const docId = get().documentId
    if (!docId || get().replaying || get().conflict) return
    const descriptor = classifyCommand(command, prelude)
    if (!descriptor) return

    const sanitized = sanitizeCommandForHistory(command)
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
    const entry: HistoryEntry = {
      id: crypto.randomUUID(),
      label: descriptor.label,
      category: descriptor.category,
      timestamp,
      enabled: true,
      pageIds,
      prelude: serializedPrelude,
      command: serializedCommand,
      blobHashes: [...blobs.keys()],
      ...(descriptor.nonReplayable ? { nonReplayable: true } : {}),
    }

    const { entries, activeIndex } = get()
    const base = activeIndex < entries.length - 1 ? entries.slice(0, activeIndex + 1) : entries
    const nextEntries = [...base, entry]
    wasmUndoDepth += 1
    wasmRedoDepth = 0
    bump({ entries: nextEntries, activeIndex: nextEntries.length - 1, notice: null })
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
    const nextFonts = [...existing, { key: command.key, blob: hash }]
    bump({ fonts: nextFonts })
  }

  const applyDirectRevert = async (kind: 'undo' | 'redo'): Promise<DocumentChange | null> => {
    const change = await engine.request({ kind })
    if (kind === 'undo') {
      const nextIndex = previousEnabledIndex(get().entries, get().activeIndex)
      wasmUndoDepth = Math.max(0, wasmUndoDepth - 1)
      wasmRedoDepth += 1
      bump({ activeIndex: nextIndex })
    } else {
      const nextIndex = nextEnabledIndex(get().entries, get().activeIndex)
      if (nextIndex !== null) {
        wasmUndoDepth += 1
        wasmRedoDepth = Math.max(0, wasmRedoDepth - 1)
        bump({ activeIndex: nextIndex })
      }
    }
    return change
  }

  const replayRevert = async (kind: 'undo' | 'redo'): Promise<DocumentChange | null> => {
    const { entries, activeIndex } = get()
    const target = kind === 'undo' ? previousEnabledIndex(entries, activeIndex) : nextEnabledIndex(entries, activeIndex)
    if (kind === 'undo' && activeIndex < 0) return null
    if (kind === 'redo' && target === null) return null
    const ok = await replayPlan(entries, target ?? -1, entries, activeIndex, kind === 'undo' ? 'undoing' : 'redoing')
    if (!ok) return null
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
      return {
        kind: 'edit',
        command: sanitizeCommandForHistory(command),
        prelude,
        documentId: docId,
        timestamp: Date.now(),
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
      encodingQueue = encodingQueue.then(() => enqueueRecord(captured.command, captured.prelude, outcome.result, captured.timestamp))
    },
  })

  return {
    documentId: null,
    entries: [],
    activeIndex: -1,
    fonts: [],
    replaying: false,
    clearing: false,
    notice: null,
    conflict: null,
    version: 0,

    hasHistory() {
      return get().entries.length > 0
    },

    canUndo() {
      return wasmUndoDepth > 0 || canReplayStepBack(get().entries, get().activeIndex)
    },

    canRedo() {
      return wasmRedoDepth > 0 || nextEnabledIndex(get().entries, get().activeIndex) !== null
    },

    attach(documentId, original, stored) {
      originalBytes = original ? original.slice() : null
      sessionPassword = null
      lastPreview = null
      wasmUndoDepth = 0
      wasmRedoDepth = 0
      pendingBlobs.clear()
      blobCache.clear()
      const next = stored ?? emptyHistory()
      set({
        documentId,
        entries: cloneValue(next.entries),
        activeIndex: Math.min(next.activeIndex, next.entries.length - 1),
        fonts: cloneValue(next.fonts ?? []),
        replaying: false,
        clearing: false,
        notice: null,
        conflict: null,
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
      wasmUndoDepth = 0
      wasmRedoDepth = 0
      pendingBlobs.clear()
      blobCache.clear()
      set({
        documentId: null,
        entries: [],
        activeIndex: -1,
        fonts: [],
        replaying: false,
        clearing: false,
        notice: null,
        conflict: null,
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
      return { history: snapshot(), blobs, version, hashes }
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

    async recordMutation(command, prelude, result, timestamp = Date.now()) {
      await (encodingQueue = encodingQueue.then(() => enqueueRecord(command, prelude, result, timestamp)))
    },

    async toggleEntry(id) {
      if (get().replaying || get().conflict) return
      const { entries, activeIndex } = get()
      const index = entries.findIndex((item) => item.id === id)
      if (index === -1) return
      const target = entries[index]
      const nextEntries = entries.map((item, idx) => (idx === index ? { ...item, enabled: !item.enabled } : item))
      await replayPlan(
        nextEntries,
        activeIndex,
        entries,
        activeIndex,
        `${target.enabled ? 'disabling' : 'enabling'} "${target.label}"`,
      )
    },

    async deleteEntry(id) {
      if (get().replaying || get().conflict) return
      const { entries, activeIndex } = get()
      const index = entries.findIndex((item) => item.id === id)
      if (index === -1) return
      const target = entries[index]
      const nextEntries = entries.filter((_, idx) => idx !== index)
      const nextActiveIndex = index <= activeIndex ? activeIndex - 1 : activeIndex
      await replayPlan(nextEntries, nextActiveIndex, entries, activeIndex, `deleting "${target.label}"`)
    },

    async jumpTo(index) {
      if (get().replaying || get().conflict) return
      const { entries, activeIndex } = get()
      const clamped = Math.max(-1, Math.min(index, entries.length - 1))
      if (clamped === activeIndex) return
      const label = clamped < 0 ? 'Original document' : entries[clamped].label
      await replayPlan(entries, clamped, entries, activeIndex, `jumping to "${label}"`)
    },

    async revertToOriginal() {
      await get().jumpTo(-1)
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
        const currentBytes = await useDocumentStore.getState().save()
        const cleared = emptyHistory()
        const saved = await documentLibrary.resetBaseline(docId, currentBytes, cleared)
        if (!saved) throw new Error('Could not clear history right now.')
        originalBytes = currentBytes.slice()
        pendingBlobs.clear()
        wasmUndoDepth = 0
        wasmRedoDepth = 0
        lastPreview = null
        bump({ entries: [], activeIndex: -1, fonts: [], conflict: null, clearing: false, notice: null })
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
      const { previousEntries, previousActiveIndex } = conflict
      await replayPlan(previousEntries, previousActiveIndex, previousEntries, previousActiveIndex, 'reverting')
    },

    async dropConflict() {
      const { conflict } = get()
      if (!conflict || get().replaying) return
      const { pendingEntries, pendingActiveIndex, entryIndex, previousEntries, previousActiveIndex } = conflict
      const nextEntries = pendingEntries.filter((_, idx) => idx !== entryIndex)
      const nextActiveIndex = entryIndex <= pendingActiveIndex ? pendingActiveIndex - 1 : pendingActiveIndex
      await replayPlan(nextEntries, nextActiveIndex, previousEntries, previousActiveIndex, 'dropping conflicting edit')
    },

    async undo() {
      if (get().replaying || get().conflict) return null
      if (wasmUndoDepth > 0) return applyDirectRevert('undo')
      if (canReplayStepBack(get().entries, get().activeIndex)) return replayRevert('undo')
      return applyDirectRevert('undo')
    },

    async redo() {
      if (get().replaying || get().conflict) return null
      if (wasmRedoDepth > 0) return applyDirectRevert('redo')
      if (nextEnabledIndex(get().entries, get().activeIndex) !== null) return replayRevert('redo')
      return applyDirectRevert('redo')
    },

    onHistoryChanged(listener) {
      historyListeners.add(listener)
      return () => historyListeners.delete(listener)
    },
  }
})
