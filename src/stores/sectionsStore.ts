import { create } from 'zustand'
import {
  allReferencedBlobHashes,
  cloneValue,
  emptyHistory,
  hashBytes,
  normalizeHistory,
  pathToNode,
  rehydrateBlobs,
  type MoveSectionMeta,
  type StoredHistory,
} from '@/lib/historyCodec.ts'
import { pdfDate } from '@/lib/pdfDate.ts'
import {
  bundleZip,
  createSection,
  disambiguateFilename,
  exportFilename,
  invertPageMap,
  movePagesToSection,
  reorderSection,
  sectionOfPage,
  stripPdfExtension,
  syncSectionsWithPages,
  type PdfSection,
} from '@/lib/sections.ts'
import { documentLibrary, type HistoryBlob } from '@/services/DocumentLibrary.ts'
import { engine } from '@/services/EngineClient.ts'
import { FileDownload } from '@/services/FileDownload.ts'
import { BACKGROUND_MAX_IMAGE_SIDE, ensurePdfImageBytes } from '@/services/imageCompressor.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useToastStore } from '@/stores/toastStore.ts'
import type {
  Command,
  InspectPdfResult,
  PageSummary,
  PieceInfoBlobPayload,
  PieceInfoSectionOriginalPayload,
  ScratchReplayStep,
  SectionExportRequest,
} from '@/types/protocol.ts'

export interface ImportFileItem {
  name: string
  bytes: Uint8Array
}

export type ImportPrompt =
  | {
      kind: 'locked'
      name: string
      bytes: Uint8Array
      wrongPassword: boolean
    }
  | {
      kind: 'mismatch'
      name: string
      bytes: Uint8Array
      password: string
      lastModified: string
      inspected: Extract<InspectPdfResult, { status: 'ready' }>
    }

interface QueuedImport {
  name: string
  bytes: Uint8Array
  before: string | null
  insertAtIndex: number | null
  password: string
  useEmbeddedHistory: boolean | null
}

export interface ExportDialogState {
  open: boolean
  mode: 'merged' | 'zip'
  mergedName: string
  zipName: string
  suffix: string
  includeHistory: boolean
  optimize: boolean
  exporting: boolean
  error: string | null
}

interface PersistedSectionsRecord {
  version: 1
  sections: PdfSection[]
}

interface SectionsStore {
  sections: PdfSection[]
  signedWarnings: string[]
  prompt: ImportPrompt | null
  importing: boolean
  exportDialog: ExportDialogState
  isMulti(): boolean
  sectionForPage(pageId: string | null | undefined): PdfSection | null
  getOriginalBytes(sectionId: string): Uint8Array | null
  initSingle(name: string, pages: PageSummary[], originalBytes: Uint8Array | null): void
  setSections(sections: PdfSection[], originals?: Map<string, Uint8Array>): void
  syncWithPages(pages: PageSummary[]): void
  enqueueImport(files: ImportFileItem[], options?: { relativeToSectionId?: string; position?: 'before' | 'after' }): Promise<void>
  submitLockedPassword(password: string): Promise<void>
  resolveMismatch(choice: 'embedded' | 'visible' | 'skip'): Promise<void>
  skipCurrentPrompt(): Promise<void>
  dismissSignedWarnings(): void
  renameSection(sectionId: string, name: string): void
  toggleCollapse(sectionId: string): void
  expandSectionForPage(pageId: string): void
  moveSection(sectionId: string, direction: 'up' | 'down'): Promise<void>
  removeSection(sectionId: string): Promise<void>
  movePages(pageIds: string[], targetSectionId: string, beforePageId: string | null): Promise<void>
  applySectionPageSnapshot(snapshot: ReadonlyArray<{ id: string; pageIds: string[] }>): void
  markSectionBaselineReset(sectionId: string, newBaselineBytes: Uint8Array): void
  markAllSectionsBaselineReset(newBaselineBytes: Uint8Array): void
  serializeMetadata(): Uint8Array | null
  collectSectionOriginals(): PieceInfoSectionOriginalPayload[]
  collectAllBlobHashes(): string[]
  persistNow(docId?: string | null): Promise<void>
  restoreFromLibrary(docId: string, pages: PageSummary[]): Promise<boolean>
  hydrateFromPieceInfo(docId: string, sectionsJson: Uint8Array, readOriginal: (id: string) => Promise<Uint8Array | null>): Promise<boolean>
  openExportDialog(mode?: 'merged' | 'zip'): void
  updateExportDialog(patch: Partial<ExportDialogState>): void
  closeExportDialog(): void
  exportSection(sectionId: string, options?: { suffix?: string; includeHistory?: boolean; optimize?: boolean }): Promise<void>
  exportAllAsZip(options?: { zipName?: string; suffix?: string; includeHistory?: boolean; optimize?: boolean }): Promise<void>
  exportMerged(options?: { name?: string; includeHistory?: boolean; optimize?: boolean }): Promise<void>
  reset(): void
}

const DEFAULT_EXPORT_DIALOG: ExportDialogState = {
  open: false,
  mode: 'merged',
  mergedName: 'merged.pdf',
  zipName: 'pdfs.zip',
  suffix: '',
  includeHistory: true,
  optimize: false,
  exporting: false,
  error: null,
}

export const useSectionsStore = create<SectionsStore>()((set, get) => {
  const originals = new Map<string, Uint8Array>()
  let queue: QueuedImport[] = []
  let activeQueued: QueuedImport | null = null
  let processing = false
  let undoStack: Array<{ sections: PdfSection[]; originals: Map<string, Uint8Array> }> = []

  const snapshotUndo = () => {
    const nextMap = new Map<string, Uint8Array>()
    for (const [k, v] of originals) nextMap.set(k, v.slice())
    undoStack.push({ sections: cloneValue(get().sections), originals: nextMap })
    if (undoStack.length > 50) undoStack.shift()
  }

  const computeMergedDefaults = () => {
    const active = useDocumentStore.getState().document
    const first = get().sections[0]?.name ?? (active.phase === 'ready' ? active.name : 'document.pdf')
    const base = stripPdfExtension(first)
    return {
      mergedName: `${base}_merged.pdf`,
      zipName: `${base}_pdfs.zip`,
    }
  }

  const rehydrateCommandForReplay = async (raw: unknown, blobs: ReadonlyMap<string, Uint8Array>): Promise<Command> => {
    const cmd = rehydrateBlobs<Command>(raw, blobs)
    if (
      cmd.kind === 'insertImage' ||
      cmd.kind === 'replaceImage' ||
      cmd.kind === 'replaceImagesMany' ||
      cmd.kind === 'setCustomBackground'
    ) {
      const maxSide = cmd.kind === 'setCustomBackground' ? BACKGROUND_MAX_IMAGE_SIDE : undefined
      cmd.bytes = await ensurePdfImageBytes(cmd.bytes, maxSide)
    }
    return cmd
  }

  const exportSingleSectionBytes = async (
    section: PdfSection,
    includeHistory: boolean,
    optimize: boolean,
  ): Promise<Uint8Array> => {
    const historyState = useHistoryStore.getState()
    const baseBytes = originals.get(section.id) ?? (await historyState.loadOriginalBytesForExport())

    // If no original baseline or section was explicitly reset or is signed, export directly with exact self-baseline.
    if (!includeHistory || section.hasSignedFields || section.baselineReset || !baseBytes) {
      let pdfBytes = await engine.request({ kind: 'extractPages', pageIds: section.pageIds })
      if (includeHistory && !section.hasSignedFields) {
        pdfBytes = await engine.request({
          kind: 'attachPieceInfoToPdf',
          pdfBytes,
          lastModified: pdfDate(new Date()),
          historyJson: new TextEncoder().encode(JSON.stringify(emptyHistory())),
          originalPdf: pdfBytes,
          blobs: [],
          optimize,
        })
      }
      return pdfBytes
    }

    const priorHistory: StoredHistory = section.priorHistory ? cloneValue(section.priorHistory) : emptyHistory()
    const priorNodeIdSet = new Set(section.priorNodeIds ?? [])
    const sessionSnap = historyState.snapshot()
    const sessionActivePath = pathToNode(sessionSnap.nodes, sessionSnap.headId)
    const priorActivePath = pathToNode(priorHistory.nodes, priorHistory.headId)

    // Gather every blob hash referenced by priorHistory, session active path, and move snapshots.
    const neededHashes = new Set<string>([
      ...allReferencedBlobHashes(priorHistory),
      ...allReferencedBlobHashes(sessionSnap),
    ])
    const moveSnapshotHashes = new Set<string>()
    for (const node of sessionActivePath) {
      if (node.moveMeta?.pagePdfBlobs) {
        for (const h of Object.values(node.moveMeta.pagePdfBlobs)) {
          neededHashes.add(h)
          moveSnapshotHashes.add(h)
        }
      }
    }
    const blobMap = await historyState.loadBlobsForExport([...neededHashes])

    // Prepare fonts (union of priorHistory + session fonts, deduped by key+blob).
    const fontKeys = new Set<string>()
    const fonts: Array<{ key: string; bytes: Uint8Array }> = []
    for (const font of [...priorHistory.fonts, ...sessionSnap.fonts]) {
      const id = `${font.key}:${font.blob}`
      if (fontKeys.has(id)) continue
      const bytes = blobMap.get(font.blob)
      if (!bytes) continue
      fontKeys.add(id)
      fonts.push({ key: font.key, bytes: bytes.slice() })
    }

    // Pre-rehydrate prior active steps (AVIF -> JPEG/PNG on main thread for scratch replay).
    const priorActiveSteps: SectionExportRequest['priorActiveSteps'] = []
    let canReplayPrior = true
    for (const node of priorActivePath) {
      if (!node.enabled) continue
      if (node.nonReplayable) {
        canReplayPrior = false
        break
      }
      try {
        const preludes: Command[] = []
        for (const raw of node.prelude) preludes.push(await rehydrateCommandForReplay(raw, blobMap))
        const command = await rehydrateCommandForReplay(node.command, blobMap)
        priorActiveSteps.push({ prelude: preludes, command, nonReplayable: node.nonReplayable })
      } catch {
        canReplayPrior = false
        break
      }
    }

    if (!canReplayPrior) {
      let pdfBytes = await engine.request({ kind: 'extractPages', pageIds: section.pageIds })
      pdfBytes = await engine.request({
        kind: 'attachPieceInfoToPdf',
        pdfBytes,
        lastModified: pdfDate(new Date()),
        historyJson: new TextEncoder().encode(JSON.stringify(emptyHistory())),
        originalPdf: pdfBytes,
        blobs: [],
        optimize,
      })
      return pdfBytes
    }

    // Pre-rehydrate session steps (skipping nodes already inside priorHistory!).
    const sessionSteps: ScratchReplayStep[] = []
    for (const node of sessionActivePath) {
      if (priorNodeIdSet.has(node.id)) continue
      if (!node.enabled) continue
      const rawCmd = node.command as Partial<Command>
      if (rawCmd.kind === 'insertDocument' || rawCmd.kind === 'insertDocumentDetailed') continue

      if (rawCmd.kind === 'movePages' && node.moveMeta) {
        sessionSteps.push({
          id: node.id,
          label: node.label,
          category: node.category,
          timestamp: node.timestamp,
          enabled: node.enabled,
          nonReplayable: node.nonReplayable,
          pageIds: [...node.pageIds],
          blobHashes: [...node.blobHashes],
          kind: 'move',
          moveMeta: cloneValue(node.moveMeta),
        })
        continue
      }

      try {
        const preludes: Command[] = []
        for (const raw of node.prelude) preludes.push(await rehydrateCommandForReplay(raw, blobMap))
        const command = await rehydrateCommandForReplay(node.command, blobMap)
        sessionSteps.push({
          id: node.id,
          label: node.label,
          category: node.category,
          timestamp: node.timestamp,
          enabled: node.enabled,
          nonReplayable: node.nonReplayable,
          prelude: preludes,
          command,
          serializedPrelude: cloneValue(node.prelude),
          serializedCommand: cloneValue(node.command),
          pageIds: [...node.pageIds],
          blobHashes: [...node.blobHashes],
          kind:
            command.kind === 'insertBlankPage' ||
            command.kind === 'insertBlankPageWithTheme' ||
            command.kind === 'insertThemedPage'
              ? 'insertBlank'
              : 'direct',
        })
      } catch {
        // Missing blob or non-replayable step -> fall back safely inside EngineHost.
        sessionSteps.push({
          id: node.id,
          label: node.label,
          category: node.category,
          timestamp: node.timestamp,
          enabled: true,
          nonReplayable: true,
          pageIds: [...node.pageIds],
          blobHashes: [...node.blobHashes],
          kind: 'direct',
        })
      }
    }

    const archiveBlobs: PieceInfoBlobPayload[] = []
    const moveSnapshotBlobs: PieceInfoBlobPayload[] = []
    for (const [hash, bytes] of blobMap) {
      archiveBlobs.push({ hash, bytes: bytes.slice() })
      if (moveSnapshotHashes.has(hash)) {
        moveSnapshotBlobs.push({ hash, bytes: bytes.slice() })
      }
    }

    const invMap = invertPageMap(section.sessionPageMap)
    const exportResult = await engine.request({
      kind: 'buildSectionExport',
      sectionId: section.id,
      originalPdf: baseBytes.slice(),
      priorHistoryJson: JSON.stringify(priorHistory),
      priorActiveSteps,
      sessionSteps,
      initialLiveToExport: [...invMap.entries()],
      expectedSectionPageIds: [...section.pageIds],
      initialSessionPageIds: [...(section.initialSessionPageIds ?? section.pageIds)],
      fonts,
      archiveBlobs,
      moveSnapshotBlobs,
      fallbackPageIds: [...section.pageIds],
      lastModified: pdfDate(new Date()),
      optimize,
      includeHistory,
    })

    return exportResult.bytes
  }

  const performInsert = async (item: QueuedImport, inspected: Extract<InspectPdfResult, { status: 'ready' }>) => {
    const existingNames = get().sections.map((s) => s.name)
    const safeName = disambiguateFilename(item.name, existingNames)
    const cleanTitle = stripPdfExtension(safeName)

    const result = await engine.request({
      kind: 'insertDocumentDetailed',
      bytes: item.bytes.slice(),
      password: item.password,
      before: item.before,
      sectionTitle: cleanTitle,
    })

    if (result.status === 'locked') {
      set({ prompt: { kind: 'locked', name: item.name, bytes: item.bytes, wrongPassword: result.wrongPassword } })
      activeQueued = item
      return false
    }

    const pageMap: Record<string, string> = {}
    for (const entry of result.pageMap) pageMap[entry.from] = entry.to

    // Preserve prior PieceInfo history & blobs if present and accepted.
    let priorHistory: StoredHistory | null = null
    let originalBytes = item.bytes.slice()
    const shouldLoadEmbedded =
      inspected.hasPieceInfo &&
      (item.useEmbeddedHistory === true || (item.useEmbeddedHistory === null && !inspected.pieceInfoMismatch))

    if (shouldLoadEmbedded && inspected.historyJson && inspected.originalPdf) {
      try {
        priorHistory = normalizeHistory(JSON.parse(new TextDecoder().decode(inspected.historyJson)))
        originalBytes = inspected.originalPdf.slice()
        const historyBlobs: HistoryBlob[] = inspected.blobs.map((b) => ({ hash: b.hash, bytes: b.bytes.slice() }))
        if (historyBlobs.length > 0) {
          useHistoryStore.getState().cacheBlobs(historyBlobs)
          const docId = useHistoryStore.getState().documentId
          if (docId) await documentLibrary.saveHistory(docId, useHistoryStore.getState().snapshot(), historyBlobs)
        }
      } catch {
        priorHistory = null
        originalBytes = item.bytes.slice()
      }
    }

    const newSection = createSection({
      name: safeName,
      originalName: item.name,
      pageIds: result.inserted,
      priorHistory,
      sessionPageMap: pageMap,
      hasSignedFields: inspected.hasSignedFields || result.hasSignedFields,
    })

    snapshotUndo()
    originals.set(newSection.id, originalBytes)

    // Ensure the very first PDF also becomes a real section if not yet initialized.
    const documents = useDocumentStore.getState()
    const currentSections = get().sections
    let nextSections: PdfSection[]
    if (currentSections.length === 0) {
      const priorPages = result.pages.filter((p) => !result.inserted.includes(p.id))
      const firstDocName = documents.document.phase === 'ready' ? documents.document.name : 'Document 1.pdf'
      const firstSnap = useHistoryStore.getState().snapshot()
      const firstPriorHistory = Object.keys(firstSnap.nodes).length > 0 ? firstSnap : null
      const firstSection = createSection({
        name: firstDocName,
        originalName: firstDocName,
        pageIds: priorPages.map((p) => p.id),
        priorHistory: firstPriorHistory,
        priorNodeIds: firstPriorHistory ? Object.keys(firstPriorHistory.nodes) : [],
        initialSessionPageIds: priorPages.map((p) => p.id),
      })
      const existingOriginal = await useHistoryStore.getState().loadOriginalBytesForExport()
      if (existingOriginal) originals.set(firstSection.id, existingOriginal.slice())
      nextSections = item.insertAtIndex === 0 ? [newSection, firstSection] : [firstSection, newSection]
    } else if (currentSections.length === 1) {
      // Transitioning from single-PDF mode to multi-PDF mode: snapshot the first PDF's history so it is never lost or duplicated.
      const existingFirst = currentSections[0]
      const firstSnap = useHistoryStore.getState().snapshot()
      const hasNodes = Object.keys(firstSnap.nodes).length > 0
      const updatedFirst: PdfSection =
        !existingFirst.priorHistory && hasNodes
          ? {
              ...existingFirst,
              priorHistory: cloneValue(firstSnap),
              priorNodeIds: Object.keys(firstSnap.nodes),
            }
          : existingFirst
      const existingOriginal = await useHistoryStore.getState().loadOriginalBytesForExport()
      if (existingOriginal && !originals.has(updatedFirst.id)) {
        originals.set(updatedFirst.id, existingOriginal.slice())
      }
      nextSections = [updatedFirst]
      const at = item.insertAtIndex !== null ? Math.max(0, Math.min(item.insertAtIndex, nextSections.length)) : nextSections.length
      nextSections.splice(at, 0, newSection)
    } else {
      nextSections = [...currentSections]
      const at = item.insertAtIndex !== null ? Math.max(0, Math.min(item.insertAtIndex, nextSections.length)) : nextSections.length
      nextSections.splice(at, 0, newSection)
    }

    nextSections = syncSectionsWithPages(nextSections, result.pages)
    documents.replacePages(result.pages)
    documents.touchPages(result.inserted)
    documents.markChanged()

    const signedWarnings =
      newSection.hasSignedFields && !get().signedWarnings.includes(safeName)
        ? [...get().signedWarnings, safeName]
        : get().signedWarnings

    set({ sections: nextSections, signedWarnings })
    void get().persistNow()
    return true
  }

  const processQueue = async () => {
    if (processing) return
    processing = true
    set({ importing: true })
    try {
      while (queue.length > 0) {
        const item = queue.shift()!
        let inspected: InspectPdfResult
        try {
          inspected = await engine.request({ kind: 'inspectPdfBytes', bytes: item.bytes.slice(), password: item.password })
        } catch (error) {
          useToastStore.getState().show('library', `Could not import ${item.name}: ${(error as Error).message}`)
          continue
        }

        if (inspected.status === 'locked') {
          activeQueued = item
          set({
            prompt: { kind: 'locked', name: item.name, bytes: item.bytes, wrongPassword: inspected.wrongPassword },
            importing: false,
          })
          return
        }

        if (inspected.pieceInfoMismatch && item.useEmbeddedHistory === null) {
          activeQueued = item
          set({
            prompt: {
              kind: 'mismatch',
              name: item.name,
              bytes: item.bytes,
              password: item.password,
              lastModified: inspected.pieceInfoLastModified ?? '',
              inspected,
            },
            importing: false,
          })
          return
        }

        const ok = await performInsert(item, inspected)
        if (!ok) {
          set({ importing: false })
          return
        }
      }
      set({ importing: false, prompt: null })
    } finally {
      processing = false
    }
  }

  return {
    sections: [],
    signedWarnings: [],
    prompt: null,
    importing: false,
    exportDialog: DEFAULT_EXPORT_DIALOG,

    isMulti() {
      return get().sections.length >= 2
    },

    sectionForPage(pageId) {
      return sectionOfPage(get().sections, pageId)
    },

    getOriginalBytes(sectionId) {
      return originals.get(sectionId)?.slice() ?? null
    },

    initSingle(name, pages, originalBytes) {
      originals.clear()
      undoStack = []
      const section = createSection({ name, originalName: name, pageIds: pages.map((p) => p.id) })
      if (originalBytes) originals.set(section.id, originalBytes.slice())
      set({ sections: [section], signedWarnings: [], prompt: null, importing: false })
    },

    setSections(sections, nextOriginals) {
      if (nextOriginals) {
        originals.clear()
        for (const [k, v] of nextOriginals) originals.set(k, v.slice())
      }
      set({ sections: cloneValue(sections) })
    },

    syncWithPages(pages) {
      const current = get().sections
      if (current.length === 0) return
      const next = syncSectionsWithPages(current, pages)
      set({ sections: next })
    },

    async enqueueImport(files, options) {
      if (files.length === 0) return
      const currentSections = get().sections
      let before: string | null = null
      let insertAtIndex: number | null = null

      if (options?.relativeToSectionId) {
        const idx = currentSections.findIndex((s) => s.id === options.relativeToSectionId)
        if (idx >= 0) {
          if (options.position === 'before') {
            insertAtIndex = idx
            before = currentSections[idx].pageIds[0] ?? null
          } else {
            insertAtIndex = idx + 1
            before = currentSections[idx + 1]?.pageIds[0] ?? null
          }
        }
      }

      const items: QueuedImport[] = files.map((file, offset) => ({
        name: file.name,
        bytes: file.bytes.slice(),
        before,
        insertAtIndex: insertAtIndex !== null ? insertAtIndex + offset : null,
        password: '',
        useEmbeddedHistory: null,
      }))
      queue.push(...items)
      await processQueue()
    },

    async submitLockedPassword(password) {
      const item = activeQueued
      if (!item) return
      activeQueued = null
      set({ prompt: null })
      queue.unshift({ ...item, password })
      await processQueue()
    },

    async resolveMismatch(choice) {
      const item = activeQueued
      const currentPrompt = get().prompt
      if (!item || currentPrompt?.kind !== 'mismatch') return
      activeQueued = null
      set({ prompt: null })
      if (choice === 'skip') {
        await processQueue()
        return
      }
      const useEmbedded = choice === 'embedded'
      const updated: QueuedImport = { ...item, useEmbeddedHistory: useEmbedded }
      set({ importing: true })
      const ok = await performInsert(updated, currentPrompt.inspected)
      set({ importing: false })
      if (ok) await processQueue()
    },

    async skipCurrentPrompt() {
      activeQueued = null
      set({ prompt: null })
      await processQueue()
    },

    dismissSignedWarnings() {
      set({ signedWarnings: [] })
    },

    renameSection(sectionId, name) {
      const trimmed = name.trim()
      if (!trimmed) return
      const current = get().sections
      const target = current.find((s) => s.id === sectionId)
      if (!target || target.name === trimmed) return
      const nextName = /\.pdf$/i.test(trimmed) ? trimmed : `${trimmed}.pdf`
      snapshotUndo()
      set({
        sections: current.map((s) => (s.id === sectionId ? { ...s, name: nextName } : s)),
      })
      void get().persistNow()
    },

    toggleCollapse(sectionId) {
      set({
        sections: get().sections.map((s) => (s.id === sectionId ? { ...s, collapsed: !s.collapsed } : s)),
      })
      void get().persistNow()
    },

    expandSectionForPage(pageId) {
      const sec = sectionOfPage(get().sections, pageId)
      if (sec?.collapsed) get().toggleCollapse(sec.id)
    },

    async moveSection(sectionId, direction) {
      const current = get().sections
      const move = reorderSection(current, sectionId, direction)
      if (!move) return
      snapshotUndo()
      const sectionsBefore = current.map((s) => ({ id: s.id, pageIds: [...s.pageIds] }))
      const sectionsAfter = move.nextSections.map((s) => ({ id: s.id, pageIds: [...s.pageIds] }))
      useHistoryStore.getState().setPendingSectionMeta({
        sectionIds: current.map((s) => s.id),
        moveMeta: {
          movedPageIds: [],
          fromSectionByPage: {},
          toSectionId: sectionId,
          beforePageId: move.before,
          targetOrder: [],
          sourceOrders: {},
          sectionsBefore,
          sectionsAfter,
        },
      })
      const change = await engine.request({ kind: 'movePages', pageIds: move.pageIds, before: move.before })
      const documents = useDocumentStore.getState()
      documents.replacePages(change.pages)
      documents.markChanged()
      set({ sections: move.nextSections })
      void get().persistNow()
    },

    async removeSection(sectionId) {
      const current = get().sections
      const target = current.find((s) => s.id === sectionId)
      if (!target) return
      const doc = useDocumentStore.getState().document
      if (doc.phase !== 'ready') return
      if (target.pageIds.length >= doc.pages.length) {
        useToastStore.getState().show('library', 'A document must keep at least one page.')
        return
      }
      snapshotUndo()
      const change = await engine.request({ kind: 'deletePages', pageIds: target.pageIds })
      const documents = useDocumentStore.getState()
      documents.replacePages(change.pages)
      documents.markChanged()
      set({ sections: current.filter((s) => s.id !== sectionId) })
      void get().persistNow()
    },

    async movePages(pageIds, targetSectionId, beforePageId) {
      if (pageIds.length === 0) return
      const current = get().sections
      const fromSectionByPage: Record<string, string> = {}
      const touchedSectionIds = new Set<string>([targetSectionId])
      const crossSectionIds: string[] = []
      for (const pid of pageIds) {
        const owner = sectionOfPage(current, pid)
        if (owner) {
          fromSectionByPage[pid] = owner.id
          touchedSectionIds.add(owner.id)
          if (owner.id !== targetSectionId) crossSectionIds.push(pid)
        }
      }

      // Capture single-page PDF snapshot bytes for every page crossing section boundaries
      // so exported destination PDFs can faithfully replay the move and any later edits to it.
      const pagePdfBlobs: Record<string, string> = {}
      const extraBlobs: HistoryBlob[] = []
      const extraBlobHashes: string[] = []
      for (const pid of crossSectionIds) {
        try {
          const singlePdf = await engine.request({ kind: 'extractPages', pageIds: [pid] })
          const hash = await hashBytes(singlePdf)
          pagePdfBlobs[pid] = hash
          extraBlobs.push({ hash, bytes: singlePdf })
          extraBlobHashes.push(hash)
        } catch {
          // If snapshot capture fails, export verification will safely fall back to self-baseline.
        }
      }
      if (extraBlobs.length > 0) {
        useHistoryStore.getState().cacheBlobs(extraBlobs)
      }

      const sectionsBefore = current.map((s) => ({ id: s.id, pageIds: [...s.pageIds] }))
      const plannedNext = movePagesToSection(current, pageIds, targetSectionId, beforePageId)
      const targetOrder = [...(plannedNext.find((s) => s.id === targetSectionId)?.pageIds ?? [])]
      const sourceOrders: Record<string, string[]> = {}
      for (const sec of current) {
        if (sec.id === targetSectionId || !touchedSectionIds.has(sec.id)) continue
        sourceOrders[sec.id] = [...(plannedNext.find((s) => s.id === sec.id)?.pageIds ?? [])]
      }
      const sectionsAfter = plannedNext.map((s) => ({ id: s.id, pageIds: [...s.pageIds] }))

      const moveMeta: MoveSectionMeta = {
        movedPageIds: [...pageIds],
        fromSectionByPage,
        toSectionId: targetSectionId,
        beforePageId,
        targetOrder,
        sourceOrders,
        ...(Object.keys(pagePdfBlobs).length > 0 ? { pagePdfBlobs } : {}),
        sectionsBefore,
        sectionsAfter,
      }

      snapshotUndo()
      useHistoryStore.getState().setPendingSectionMeta({
        sectionIds: [...touchedSectionIds],
        moveMeta,
        extraBlobHashes,
      })

      const change = await engine.request({ kind: 'movePages', pageIds, before: beforePageId })
      const documents = useDocumentStore.getState()
      const nextSections = syncSectionsWithPages(plannedNext, change.pages)
      documents.replacePages(change.pages)
      documents.markChanged()
      set({ sections: nextSections })
      void get().persistNow()
    },

    applySectionPageSnapshot(snapshot) {
      const current = get().sections
      if (current.length === 0 || snapshot.length === 0) return
      const byId = new Map(current.map((s) => [s.id, s]))
      const rebuilt: PdfSection[] = []
      for (const entry of snapshot) {
        const existing = byId.get(entry.id)
        if (existing && entry.pageIds.length > 0) {
          rebuilt.push({ ...existing, pageIds: [...entry.pageIds] })
        }
      }
      if (rebuilt.length > 0) {
        set({ sections: rebuilt })
        void get().persistNow()
      }
    },

    markSectionBaselineReset(sectionId, newBaselineBytes) {
      originals.set(sectionId, newBaselineBytes.slice())
      set({
        sections: get().sections.map((s) =>
          s.id === sectionId ? { ...s, priorHistory: emptyHistory(), baselineReset: true } : s,
        ),
      })
      void get().persistNow()
    },

    markAllSectionsBaselineReset(newBaselineBytes) {
      for (const sec of get().sections) {
        originals.set(sec.id, newBaselineBytes.slice())
      }
      set({
        sections: get().sections.map((s) => ({ ...s, priorHistory: emptyHistory(), baselineReset: true })),
      })
      void get().persistNow()
    },

    serializeMetadata() {
      const sections = get().sections
      if (sections.length < 2) return null
      const payload: PersistedSectionsRecord = { version: 1, sections: cloneValue(sections) }
      return new TextEncoder().encode(JSON.stringify(payload))
    },

    collectSectionOriginals() {
      const out: PieceInfoSectionOriginalPayload[] = []
      for (const sec of get().sections) {
        const bytes = originals.get(sec.id)
        if (bytes) out.push({ id: sec.id, bytes: bytes.slice() })
      }
      return out
    },

    collectAllBlobHashes() {
      const hashes = new Set<string>()
      for (const sec of get().sections) {
        if (sec.priorHistory) {
          for (const h of allReferencedBlobHashes(sec.priorHistory)) hashes.add(h)
        }
      }
      return [...hashes]
    },

    async persistNow(docId) {
      const id = docId ?? useHistoryStore.getState().documentId
      if (!id) return
      const sections = get().sections
      const payload: PersistedSectionsRecord = { version: 1, sections: cloneValue(sections) }
      const origBlobs: HistoryBlob[] = []
      // Store section originals in IDB blobs using synthetic deterministic keys.
      for (const sec of sections) {
        const bytes = originals.get(sec.id)
        if (bytes) origBlobs.push({ hash: `section-orig:${sec.id}`, bytes: bytes.slice() })
      }
      try {
        await documentLibrary.saveSections(id, payload, origBlobs)
      } catch {
        // Non-fatal persistence error; in-memory state stays intact.
      }
    },

    async restoreFromLibrary(docId, pages) {
      try {
        const raw = (await documentLibrary.getSections(docId)) as PersistedSectionsRecord | null
        if (!raw || raw.version !== 1 || !Array.isArray(raw.sections) || raw.sections.length === 0) {
          return false
        }
        const origKeys = raw.sections.map((s) => `section-orig:${s.id}`)
        const loaded = await documentLibrary.getBlobs(origKeys)
        originals.clear()
        for (const sec of raw.sections) {
          const bytes = loaded.get(`section-orig:${sec.id}`)
          if (bytes) originals.set(sec.id, bytes.slice())
        }
        const synced = syncSectionsWithPages(raw.sections, pages)
        set({ sections: synced })
        return synced.length >= 2
      } catch {
        return false
      }
    },

    async hydrateFromPieceInfo(docId, sectionsJson, readOriginal) {
      try {
        const parsed = JSON.parse(new TextDecoder().decode(sectionsJson)) as PersistedSectionsRecord
        if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.sections)) return false
        originals.clear()
        const origBlobs: HistoryBlob[] = []
        for (const sec of parsed.sections) {
          const bytes = await readOriginal(sec.id)
          if (bytes) {
            originals.set(sec.id, bytes.slice())
            origBlobs.push({ hash: `section-orig:${sec.id}`, bytes: bytes.slice() })
          }
        }
        set({ sections: cloneValue(parsed.sections) })
        await documentLibrary.saveSections(docId, parsed, origBlobs)
        return parsed.sections.length >= 2
      } catch {
        return false
      }
    },

    openExportDialog(mode = 'merged') {
      const defaults = computeMergedDefaults()
      set({
        exportDialog: {
          ...DEFAULT_EXPORT_DIALOG,
          open: true,
          mode,
          mergedName: defaults.mergedName,
          zipName: defaults.zipName,
          includeHistory: true,
          optimize: false,
          error: null,
        },
      })
    },

    updateExportDialog(patch) {
      set({ exportDialog: { ...get().exportDialog, ...patch } })
    },

    closeExportDialog() {
      set({ exportDialog: { ...get().exportDialog, open: false, exporting: false, error: null } })
    },

    async exportSection(sectionId, options) {
      const section = get().sections.find((s) => s.id === sectionId)
      if (!section || section.pageIds.length === 0) return
      const suffix = options?.suffix ?? ''
      const includeHistory = options?.includeHistory ?? true
      const optimize = options?.optimize ?? false

      const pdfBytes = await exportSingleSectionBytes(section, includeHistory, optimize)
      const filename = exportFilename(section.name, suffix, [])
      await FileDownload.offer(filename, pdfBytes)
    },

    async exportAllAsZip(options) {
      const sections = get().sections
      if (sections.length === 0) return
      const defaults = computeMergedDefaults()
      const zipName = (options?.zipName?.trim() || defaults.zipName).replace(/(?<!\.zip)$/i, (m) => (m.endsWith('.zip') ? '' : '.zip'))
      const suffix = options?.suffix ?? ''
      const includeHistory = options?.includeHistory ?? true
      const optimize = options?.optimize ?? false

      set({ exportDialog: { ...get().exportDialog, exporting: true, error: null } })
      try {
        const entries: Array<{ name: string; bytes: Uint8Array }> = []
        const usedNames = new Set<string>()
        for (const section of sections) {
          if (section.pageIds.length === 0) continue
          const pdfBytes = await exportSingleSectionBytes(section, includeHistory, optimize)
          const name = exportFilename(section.name, suffix, usedNames)
          usedNames.add(name)
          entries.push({ name, bytes: pdfBytes })
        }
        const zipped = bundleZip(entries)
        await FileDownload.offer(zipName.toLowerCase().endsWith('.zip') ? zipName : `${zipName}.zip`, zipped, 'application/zip')
        get().closeExportDialog()
      } catch (error) {
        set({ exportDialog: { ...get().exportDialog, exporting: false, error: (error as Error).message } })
      }
    },

    async exportMerged(options) {
      const sections = get().sections
      const defaults = computeMergedDefaults()
      const name = (options?.name?.trim() || defaults.mergedName)
      const finalName = /\.pdf$/i.test(name) ? name : `${name}.pdf`
      const includeHistory = options?.includeHistory ?? true
      const optimize = options?.optimize ?? false

      set({ exportDialog: { ...get().exportDialog, exporting: true, error: null } })
      try {
        let bytes: Uint8Array
        if (sections.length >= 2) {
          // Build clean merged PDF with top-level outline bookmarks per section.
          const sectionArgs = sections.map((s) => ({ title: s.name, pageIds: s.pageIds }))
          bytes = await engine.request({ kind: 'extractMergedWithSections', sections: sectionArgs, optimize })
          if (includeHistory) {
            const hasAnySigned = sections.some((s) => s.hasSignedFields) || (await engine.request({ kind: 'hasSignedFields' }))
            if (!hasAnySigned) {
              const historyState = useHistoryStore.getState()
              const snap = historyState.snapshot()
              const allHashes = [...new Set([...allReferencedBlobHashes(snap), ...get().collectAllBlobHashes()])]
              const blobMap = await historyState.loadBlobsForExport(allHashes)
              const blobs: PieceInfoBlobPayload[] = []
              for (const hash of allHashes) {
                const raw = blobMap.get(hash)
                if (raw) blobs.push({ hash, bytes: raw.slice() })
              }
              const baseBytes = (await historyState.loadOriginalBytesForExport()) ?? bytes
              const sectionsJson = get().serializeMetadata()
              const sectionOriginals = get().collectSectionOriginals()
              const fingerprint = await engine.request({ kind: 'visibleFingerprint' })
              bytes = await engine.request({
                kind: 'saveWithPieceInfo',
                optimize,
                lastModified: pdfDate(new Date()),
                fingerprint,
                historyJson: new TextEncoder().encode(JSON.stringify(snap)),
                originalPdf: baseBytes,
                blobs,
                sectionsJson: sectionsJson ?? undefined,
                sectionOriginals,
              })
            }
          }
        } else {
          bytes = includeHistory
            ? await useHistoryStore.getState().saveWithEmbeddedHistory(optimize)
            : await useHistoryStore.getState().exportCleanCopy(optimize)
        }
        await FileDownload.offer(finalName, bytes)
        get().closeExportDialog()
      } catch (error) {
        set({ exportDialog: { ...get().exportDialog, exporting: false, error: (error as Error).message } })
      }
    },

    reset() {
      originals.clear()
      queue = []
      activeQueued = null
      undoStack = []
      set({
        sections: [],
        signedWarnings: [],
        prompt: null,
        importing: false,
        exportDialog: DEFAULT_EXPORT_DIALOG,
      })
    },
  }
})

// Keep sections synced whenever document pages change (insert blank, delete page, undo/redo, etc.).
useDocumentStore.subscribe((state, previous) => {
  if (state.document.phase === 'ready' && previous.document.phase === 'ready') {
    if (state.document.session !== previous.document.session) {
      return
    }
    if (state.document.pages !== previous.document.pages && useSectionsStore.getState().sections.length > 0) {
      useSectionsStore.getState().syncWithPages(state.document.pages)
    }
  }
})

onDocumentReplaced((ready) => {
  if (!ready) useSectionsStore.getState().reset()
})
