import type { Engine } from '@wasm/tintenfisch_wasm.js'
import {
  appendNode,
  emptyHistory,
  normalizeHistory,
  type HistoryCategory,
  type StoredHistory,
} from '@/lib/historyCodec.ts'
import { remapPageIdsDeep, splitCommandForSection } from '@/lib/sections.ts'
import type {
  Command,
  InsertResult,
  PageSummary,
  PagesChange,
  RenderedTile,
  Request,
  Response,
  SectionExportRequest,
  SectionExportResult,
} from '@/types/protocol.ts'

export type EngineBackend = Pick<
  Engine,
  | 'open'
  | 'unlock'
  | 'pages'
  | 'renderTile'
  | 'save'
  | 'hasSignedFields'
  | 'visibleFingerprint'
  | 'saveWithoutPieceInfo'
  | 'beginPieceInfoSave'
  | 'addPieceInfoBlob'
  | 'finishPieceInfoSave'
  | 'readPieceInfoMeta'
  | 'readPieceInfoHistory'
  | 'readPieceInfoOriginal'
  | 'readPieceInfoBlob'
  | 'setPieceInfoSectionsJson'
  | 'addPieceInfoSectionOriginal'
  | 'readPieceInfoSections'
  | 'readPieceInfoSectionOriginal'
  | 'insertDocumentDetailed'
  | 'extractMergedWithSections'
  | 'inspectPdfBytes'
  | 'attachPieceInfoToPdf'
  | 'beginScratch'
  | 'endScratch'
  | 'hitText'
  | 'hitDraft'
  | 'textBlocks'
  | 'selectText'
  | 'find'
  | 'paragraphText'
  | 'previewEdit'
  | 'previewNewText'
  | 'pageFonts'
  | 'registerFontReplacement'
  | 'images'
  | 'setFocusedImage'
  | 'matchingImages'
  | 'insertImage'
  | 'moveImage'
  | 'replaceImage'
  | 'deleteImage'
  | 'deleteMatchingImages'
  | 'matchingImagesWithOptions'
  | 'deleteImagesMany'
  | 'moveImagesMany'
  | 'replaceImagesMany'
  | 'deleteObjects'
  | 'moveObjects'
  | 'matchingObjectGroups'
  | 'vectors'
  | 'matchingVectors'
  | 'matchingVectorGroups'
  | 'transformVectors'
  | 'transformVectorsMany'
  | 'restyleVectors'
  | 'restyleVectorsMany'
  | 'reshapeVector'
  | 'reorderVectors'
  | 'deleteVectors'
  | 'exportVectorsSvg'
  | 'insertSvg'
  | 'replaceVectorsWithSvg'
  | 'outline'
  | 'protection'
  | 'grantOwnerRights'
  | 'protect'
  | 'unprotect'
  | 'addBookmark'
  | 'renameBookmark'
  | 'retargetBookmark'
  | 'moveBookmark'
  | 'deleteBookmark'
  | 'links'
  | 'addLink'
  | 'updateLink'
  | 'commitEdit'
  | 'cancelEdit'
  | 'matchingText'
  | 'paragraphInfo'
  | 'textParagraphs'
  | 'deleteTextMatches'
  | 'previewBulkText'
  | 'clearBulkPreview'
  | 'editTextMatches'
  | 'undo'
  | 'redo'
  | 'rotatePages'
  | 'deletePages'
  | 'movePages'
  | 'insertBlankPage'
  | 'insertDocument'
  | 'extractPages'
  | 'comments'
  | 'addMarkup'
  | 'deleteComment'
  | 'setCommentContents'
  | 'applyRedactions'
  | 'fields'
  | 'setField'
  | 'addField'
  | 'setFieldProperties'
  | 'moveWidget'
  | 'deleteField'
  | 'addInkSignature'
  | 'addImageSignature'
  | 'inspectCertificate'
  | 'signField'
  | 'signatures'
  | 'themeCatalog'
  | 'documentTheme'
  | 'applyTheme'
  | 'setPageThemeRole'
  | 'setCustomBackground'
  | 'removeTheme'
  | 'insertBlankPageWithTheme'
  | 'insertThemedPage'
  | 'revision'
  | 'missingFontFiles'
  | 'registerFont'
>

export type FontFetcher = (fileName: string) => Promise<Uint8Array | undefined>

export interface HostReply {
  response: Response
  transfer: Transferable[]
}

export class EngineHost {
  readonly #engine: EngineBackend
  readonly #fetchFont: FontFetcher
  readonly #fonts = new Map<string, Promise<void>>()

  constructor(engine: EngineBackend, fetchFont: FontFetcher) {
    this.#engine = engine
    this.#fetchFont = fetchFont
  }

  async prepare(request: Request): Promise<void> {
    if (request.kind !== 'renderTile') return
    let missing: string[]
    try {
      missing = this.#engine.missingFontFiles(request.pageId)
    } catch {
      return
    }
    await Promise.all(missing.map((fileName) => this.#loadFont(fileName)))
  }

  #loadFont(fileName: string): Promise<void> {
    let loading = this.#fonts.get(fileName)
    if (!loading) {
      loading = this.#fetchFont(fileName)
        .then((bytes) => {
          if (bytes) this.#engine.registerFont(fileName, bytes)
        })
        .catch(() => undefined)
      this.#fonts.set(fileName, loading)
    }
    return loading
  }

  handle(request: Request): HostReply {
    try {
      const result = this.#execute(request)
      return { response: { id: request.id, ok: true, result, revision: this.#engine.revision() }, transfer: EngineHost.#transferablesOf(result) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { response: { id: request.id, ok: false, error: message }, transfer: [] }
    }
  }

  #execute(command: Command): unknown {
    switch (command.kind) {
      case 'open':
        return this.#engine.open(command.bytes)
      case 'unlock':
        return this.#engine.unlock(command.password)
      case 'pages':
        return this.#engine.pages()
      case 'renderTile':
        return this.#renderTile(command)
      case 'save':
        return this.#engine.save(command.optimize)
      case 'hasSignedFields':
        return this.#engine.hasSignedFields()
      case 'visibleFingerprint':
        return this.#engine.visibleFingerprint()
      case 'saveWithoutPieceInfo':
        return this.#engine.saveWithoutPieceInfo(command.optimize)
      case 'saveWithPieceInfo':
        this.#engine.beginPieceInfoSave(command.lastModified, command.fingerprint, command.historyJson, command.originalPdf)
        for (const blob of command.blobs) {
          this.#engine.addPieceInfoBlob(blob.hash, blob.bytes)
        }
        if (command.sectionsJson) {
          this.#engine.setPieceInfoSectionsJson(command.sectionsJson)
        }
        if (command.sectionOriginals) {
          for (const orig of command.sectionOriginals) {
            this.#engine.addPieceInfoSectionOriginal(orig.id, orig.bytes)
          }
        }
        return this.#engine.finishPieceInfoSave(command.optimize)
      case 'readPieceInfoMeta':
        return this.#engine.readPieceInfoMeta()
      case 'readPieceInfoHistory':
        return this.#engine.readPieceInfoHistory() ?? null
      case 'readPieceInfoOriginal':
        return this.#engine.readPieceInfoOriginal() ?? null
      case 'readPieceInfoBlob':
        return this.#engine.readPieceInfoBlob(command.hash) ?? null
      case 'readPieceInfoSections':
        return this.#engine.readPieceInfoSections() ?? null
      case 'readPieceInfoSectionOriginal':
        return this.#engine.readPieceInfoSectionOriginal(command.sectionId) ?? null
      case 'insertDocumentDetailed':
        return this.#engine.insertDocumentDetailed(command.bytes, command.password, command.before, command.sectionTitle ?? undefined)
      case 'extractMergedWithSections':
        return this.#engine.extractMergedWithSections(command.sections, command.optimize)
      case 'inspectPdfBytes':
        return this.#engine.inspectPdfBytes(command.bytes, command.password)
      case 'attachPieceInfoToPdf':
        return this.#engine.attachPieceInfoToPdf(
          command.pdfBytes,
          command.lastModified,
          command.historyJson,
          command.originalPdf,
          command.blobs,
          command.optimize,
        )
      case 'buildSectionExport':
        return this.#buildSectionExport(command)
      case 'hitText':
        return this.#engine.hitText(command.pageId, command.x, command.y)
      case 'hitDraft':
        return this.#engine.hitDraft(command.pageId, command.x, command.y)
      case 'textBlocks':
        return this.#engine.textBlocks(command.pageId)
      case 'selectText': {
        const { anchor, focus } = command
        return this.#engine.selectText(command.pageId, new Uint32Array([anchor.line, anchor.offset]), new Uint32Array([focus.line, focus.offset]), command.unit)
      }
      case 'find':
        return this.#engine.find(command.query)
      case 'paragraphText':
        return this.#engine.paragraphText(command.pageId, command.line)
      case 'previewEdit':
        return this.#engine.previewEdit(command.pageId, command.line, command.draft)
      case 'previewNewText':
        return this.#engine.previewNewText(command.pageId, command.draft)
      case 'pageFonts':
        return this.#engine.pageFonts(command.pageId)
      case 'registerFontReplacement':
        return this.#engine.registerFontReplacement(command.key, command.bytes)
      case 'images':
        return this.#engine.images(command.pageId)
      case 'setFocusedImage':
        return this.#engine.setFocusedImage(command.pageId ?? undefined, command.index ?? undefined)
      case 'matchingImages':
        return this.#engine.matchingImages(command.pageId, command.index)
      case 'insertImage':
        return this.#engine.insertImage(command.pageId, command.bytes, command.x, command.y)
      case 'moveImage':
        return this.#engine.moveImage(command.pageId, command.index, command.frame)
      case 'replaceImage':
        return this.#engine.replaceImage(command.pageId, command.index, command.bytes)
      case 'deleteImage':
        return this.#engine.deleteImage(command.pageId, command.index)
      case 'deleteMatchingImages':
        return this.#engine.deleteMatchingImages(command.pageId, command.index)
      case 'matchingImagesWithOptions':
        return this.#engine.matchingImagesWithOptions(command.pageId, command.index, command.options)
      case 'deleteImagesMany':
        return this.#engine.deleteImagesMany(command.targets)
      case 'moveImagesMany':
        return this.#engine.moveImagesMany(command.targets, command.dx, command.dy)
      case 'replaceImagesMany':
        return this.#engine.replaceImagesMany(command.targets, command.bytes)
      case 'deleteObjects':
        return this.#engine.deleteObjects(command.selection)
      case 'moveObjects':
        return this.#engine.moveObjects(command.selection, command.dx, command.dy)
      case 'matchingObjectGroups':
        return this.#engine.matchingObjectGroups(command.pageId, command.selection, command.options)
      case 'vectors':
        return this.#engine.vectors(command.pageId)
      case 'matchingVectors':
        return this.#engine.matchingVectors(command.pageId, command.index)
      case 'matchingVectorGroups':
        return this.#engine.matchingVectorGroups(command.pageId, new Uint32Array(command.indices), command.options)
      case 'transformVectors':
        return this.#engine.transformVectors(command.pageId, new Uint32Array(command.indices), command.matrix)
      case 'transformVectorsMany':
        return this.#engine.transformVectorsMany(command.targets, command.matrix)
      case 'restyleVectors':
        return this.#engine.restyleVectors(command.pageId, new Uint32Array(command.indices), command.style)
      case 'restyleVectorsMany':
        return this.#engine.restyleVectorsMany(command.targets, command.style)
      case 'reshapeVector':
        return this.#engine.reshapeVector(command.pageId, command.index, command.segments)
      case 'reorderVectors':
        return this.#engine.reorderVectors(command.pageId, new Uint32Array(command.indices), command.order)
      case 'deleteVectors':
        return this.#engine.deleteVectors(command.targets)
      case 'exportVectorsSvg':
        return this.#engine.exportVectorsSvg(command.pageId, new Uint32Array(command.indices))
      case 'insertSvg':
        return this.#engine.insertSvg(command.pageId, command.svg, command.x, command.y)
      case 'replaceVectorsWithSvg':
        return this.#engine.replaceVectorsWithSvg(command.pageId, new Uint32Array(command.indices), command.svg)
      case 'outline':
        return this.#engine.outline()
      case 'protection':
        return this.#engine.protection()
      case 'grantOwnerRights':
        return this.#engine.grantOwnerRights(command.password)
      case 'protect':
        return this.#engine.protect(command.userPassword, command.ownerPassword, command.permissions, command.entropy)
      case 'unprotect':
        return this.#engine.unprotect()
      case 'addBookmark':
        return this.#engine.addBookmark(command.parent ?? undefined, command.index, command.title, command.target)
      case 'renameBookmark':
        return this.#engine.renameBookmark(command.bookmarkId, command.title)
      case 'retargetBookmark':
        return this.#engine.retargetBookmark(command.bookmarkId, command.target)
      case 'moveBookmark':
        return this.#engine.moveBookmark(command.bookmarkId, command.parent ?? undefined, command.index)
      case 'deleteBookmark':
        return this.#engine.deleteBookmark(command.bookmarkId)
      case 'links':
        return this.#engine.links(command.pageId)
      case 'addLink':
        return this.#engine.addLink(command.pageId, command.rect, command.target)
      case 'updateLink':
        return this.#engine.updateLink(command.pageId, command.linkId, command.rect, command.target)
      case 'commitEdit':
        return this.#engine.commitEdit(command.uiState)
      case 'cancelEdit':
        return this.#engine.cancelEdit()
      case 'matchingText':
        return this.#engine.matchingText(command.pageId, command.line, command.mode, command.options)
      case 'paragraphInfo':
        return this.#engine.paragraphInfo(command.pageId, command.line)
      case 'textParagraphs':
        return this.#engine.textParagraphs(command.pageId)
      case 'deleteTextMatches':
        return this.#engine.deleteTextMatches(command.targets)
      case 'previewBulkText':
        return this.#engine.previewBulkText(command.request)
      case 'clearBulkPreview':
        return this.#engine.clearBulkPreview()
      case 'editTextMatches':
        return this.#engine.editTextMatches(command.request)
      case 'rotatePages':
        return this.#engine.rotatePages(command.pageIds, command.quarterTurns)
      case 'deletePages':
        return this.#engine.deletePages(command.pageIds)
      case 'movePages':
        return this.#engine.movePages(command.pageIds, command.before)
      case 'insertBlankPage':
        return this.#engine.insertBlankPage(command.before, command.width, command.height)
      case 'insertDocument':
        return this.#engine.insertDocument(command.bytes, command.password, command.before)
      case 'extractPages':
        return this.#engine.extractPages(command.pageIds)
      case 'comments':
        return this.#engine.comments()
      case 'addMarkup':
        return this.#engine.addMarkup(command.pageId, command.markup, command.style)
      case 'deleteComment':
        return this.#engine.deleteComment(command.pageId, command.commentId)
      case 'setCommentContents':
        return this.#engine.setCommentContents(command.commentId, command.contents, command.date)
      case 'applyRedactions':
        return this.#engine.applyRedactions()
      case 'fields':
        return this.#engine.fields()
      case 'setField':
        return this.#engine.setField(command.fieldId, command.input)
      case 'addField':
        return this.#engine.addField(command.pageId, command.field)
      case 'setFieldProperties':
        return this.#engine.setFieldProperties(command.fieldId, command.properties)
      case 'moveWidget': {
        const { x, y, width, height } = command.rect
        return this.#engine.moveWidget(command.pageId, command.widgetId, x, y, width, height)
      }
      case 'deleteField':
        return this.#engine.deleteField(command.fieldId)
      case 'addSignature': {
        const { pageId, rect, name, mark } = command
        if (mark.kind === 'ink') return this.#engine.addInkSignature(pageId, rect, name, { strokes: mark.strokes, penWidth: mark.penWidth, color: mark.color })
        return this.#engine.addImageSignature(pageId, rect, name, mark.width, mark.height, mark.rgba)
      }
      case 'inspectCertificate':
        return this.#engine.inspectCertificate(command.certificate, command.password, command.now)
      case 'signField':
        return this.#engine.signField(command.fieldId, command.certificate, command.password, command.reason, command.location, command.date)
      case 'signatures':
        return this.#engine.signatures(command.now)
      case 'themeCatalog':
        return this.#engine.themeCatalog()
      case 'documentTheme':
        return this.#engine.documentTheme()
      case 'applyTheme':
        return this.#engine.applyTheme(command.request)
      case 'setPageThemeRole':
        return this.#engine.setPageThemeRole(command.request)
      case 'setCustomBackground':
        return this.#engine.setCustomBackground(
          command.name,
          command.bytes,
          command.fit,
          command.scope,
          command.pageIds ?? undefined,
          command.opacity,
          command.blend,
          command.removeWhiteBackdrop,
        )
      case 'removeTheme':
        return this.#engine.removeTheme(command.pageIds ?? undefined)
      case 'insertBlankPageWithTheme':
        return this.#engine.insertBlankPageWithTheme(command.before, command.width, command.height, command.inheritTheme)
      case 'insertThemedPage':
        return this.#engine.insertThemedPage(command.before, command.width, command.height, command.role, command.themeId ?? undefined, command.variantId ?? undefined)
      case 'undo':
        return this.#engine.undo()
      case 'redo':
        return this.#engine.redo()
    }
  }

  #renderTile(command: Extract<Command, { kind: 'renderTile' }>): RenderedTile {
    const tile = this.#engine.renderTile(command.pageId, command.scale, command.x, command.y, command.width, command.height)
    try {
      return { width: tile.width, height: tile.height, rgba: tile.takePixels() }
    } finally {
      tile.free()
    }
  }

  #buildSectionExport(req: SectionExportRequest): SectionExportResult {
    const fallback = (): SectionExportResult => {
      const pdfBytes = this.#engine.extractPages(req.fallbackPageIds)
      if (!req.includeHistory) return { bytes: pdfBytes, usedFallbackBaseline: true }
      const emptyJson = new TextEncoder().encode(JSON.stringify(emptyHistory()))
      const bytes = this.#engine.attachPieceInfoToPdf(pdfBytes, req.lastModified, emptyJson, pdfBytes, [], req.optimize)
      return { bytes, usedFallbackBaseline: true }
    }

    const moveBlobs = new Map<string, Uint8Array>()
    for (const blob of req.moveSnapshotBlobs) moveBlobs.set(blob.hash, blob.bytes)
    const archiveBlobs = new Map<string, Uint8Array>()
    for (const blob of req.archiveBlobs) archiveBlobs.set(blob.hash, blob.bytes)

    const resolveBefore = (
      order: readonly string[] | null,
      afterId: string | null,
      simPages: readonly string[],
      liveToExport: ReadonlyMap<string, string>,
      exclude: ReadonlySet<string> = new Set(),
    ): string | null => {
      const simSet = new Set(simPages)
      if (order && afterId) {
        const idx = order.indexOf(afterId)
        if (idx >= 0) {
          for (let i = idx; i < order.length; i++) {
            const candidate = order[i]
            if (exclude.has(candidate)) continue
            const mapped = liveToExport.get(candidate)
            if (mapped && simSet.has(mapped)) return mapped
          }
          return null
        }
      }
      if (afterId) {
        const mapped = liveToExport.get(afterId)
        if (mapped && simSet.has(mapped) && !exclude.has(afterId)) return mapped
      }
      return null
    }

    const findAnchorAfterMovedIn = (
      targetOrder: readonly string[],
      movedInIds: ReadonlySet<string>,
      simPages: readonly string[],
      liveToExport: ReadonlyMap<string, string>,
    ): string | null => {
      const simSet = new Set(simPages)
      let lastMovedIdx = -1
      for (let i = 0; i < targetOrder.length; i++) {
        if (movedInIds.has(targetOrder[i])) lastMovedIdx = i
      }
      if (lastMovedIdx < 0) return null
      for (let i = lastMovedIdx + 1; i < targetOrder.length; i++) {
        const candidate = targetOrder[i]
        if (movedInIds.has(candidate)) continue
        const mapped = liveToExport.get(candidate)
        if (mapped && simSet.has(mapped)) return mapped
      }
      return null
    }

    const findAnchorForInSectionMove = (
      targetOrder: readonly string[],
      stayedIds: ReadonlySet<string>,
      simPages: readonly string[],
      liveToExport: ReadonlyMap<string, string>,
    ): string | null => {
      const simSet = new Set(simPages)
      let lastStayedIdx = -1
      for (let i = 0; i < targetOrder.length; i++) {
        if (stayedIds.has(targetOrder[i])) lastStayedIdx = i
      }
      if (lastStayedIdx < 0) return null
      for (let i = lastStayedIdx + 1; i < targetOrder.length; i++) {
        const candidate = targetOrder[i]
        if (stayedIds.has(candidate)) continue
        const mapped = liveToExport.get(candidate)
        if (mapped && simSet.has(mapped)) return mapped
      }
      return null
    }

    try {
      const initialPages = this.#engine.beginScratch(req.originalPdf.slice()) as PageSummary[]
      try {
        // Register replacement fonts inside scratch document.
        for (const font of req.fonts) {
          this.#engine.registerFontReplacement(font.key, font.bytes.slice())
        }

        // Replay section's own priorHistory active path to reach its exact pre-session tip.
        let simPages = initialPages.map((p) => p.id)
        for (const prior of req.priorActiveSteps) {
          if (prior.nonReplayable) return fallback()
          for (const pre of prior.prelude) {
            this.#execute(pre)
          }
          const res = this.#execute(prior.command)
          if (
            (prior.command.kind === 'insertDocument' || prior.command.kind === 'insertDocumentDetailed') &&
            typeof res === 'object' &&
            res !== null &&
            'status' in res &&
            (res as { status?: string }).status === 'locked'
          ) {
            return fallback()
          }
          simPages = (this.#engine.pages() as PageSummary[]).map((p) => p.id)
        }

        const liveToExport = new Map<string, string>(req.initialLiveToExport)
        // If this was the first PDF in the session (no remapping yet), initialize identity map for existing pages.
        if (liveToExport.size === 0) {
          for (const id of simPages) liveToExport.set(id, id)
        }

        let sectionHistory: StoredHistory = normalizeHistory(JSON.parse(req.priorHistoryJson))
        const deferredDeletes: Array<{ stepId: string; label: string; timestamp: number; exportIds: string[] }> = []
        const usedBlobHashes = new Set<string>()
        for (const font of sectionHistory.fonts) usedBlobHashes.add(font.blob)
        for (const node of Object.values(sectionHistory.nodes)) {
          for (const h of node.blobHashes) usedBlobHashes.add(h)
        }

        const flushDeferredDeletes = () => {
          while (deferredDeletes.length > 0) {
            const next = deferredDeletes[0]
            const simSet = new Set(simPages)
            const alive = next.exportIds.filter((id) => simSet.has(id))
            if (alive.length === 0) {
              deferredDeletes.shift()
              continue
            }
            if (alive.length >= simPages.length) break
            deferredDeletes.shift()
            const change = this.#engine.deletePages(alive) as PagesChange
            simPages = change.pages.map((p) => p.id)
            const appended = appendNode(sectionHistory, {
              id: `${req.sectionId.slice(0, 8)}-${next.stepId}-out`,
              label: next.label,
              category: 'page',
              timestamp: next.timestamp,
              enabled: true,
              pageIds: alive,
              prelude: [],
              command: { kind: 'deletePages', pageIds: alive },
              blobHashes: [],
            })
            sectionHistory = appended.history
          }
        }

        // Fold each enabled session step onto the scratch document + sectionHistory.
        for (const step of req.sessionSteps) {
          if (!step.enabled) continue
          if (step.nonReplayable) return fallback()

          if (step.kind === 'move' && step.moveMeta) {
            const meta = step.moveMeta
            const movedIn = meta.movedPageIds.filter(
              (pid) => meta.toSectionId === req.sectionId && meta.fromSectionByPage[pid] !== req.sectionId,
            )
            const movedOut = meta.movedPageIds.filter(
              (pid) => meta.fromSectionByPage[pid] === req.sectionId && meta.toSectionId !== req.sectionId,
            )
            const stayedIn = meta.movedPageIds.filter(
              (pid) => meta.fromSectionByPage[pid] === req.sectionId && meta.toSectionId === req.sectionId,
            )

            // 1) Pages moved INTO this section -> insertDocument snapshot(s) at exact position!
            if (movedIn.length > 0) {
              const movedInSet = new Set(movedIn)
              // Insert in the exact order they appear inside targetOrder.
              const orderedMovedIn = meta.targetOrder.filter((pid) => movedInSet.has(pid))
              const anchor = findAnchorAfterMovedIn(meta.targetOrder, movedInSet, simPages, liveToExport)
              // Insert one by one before `anchor` so every page gets its own exact ObjId mapping.
              for (let i = 0; i < orderedMovedIn.length; i++) {
                const pid = orderedMovedIn[i]
                const hash = meta.pagePdfBlobs?.[pid]
                const pdfBytes = hash ? moveBlobs.get(hash) : undefined
                if (!hash || !pdfBytes) return fallback()
                const res = this.#engine.insertDocument(pdfBytes.slice(), '', anchor) as InsertResult
                if (res.status === 'locked' || res.inserted.length === 0) return fallback()
                liveToExport.set(pid, res.inserted[0])
                simPages = res.pages.map((p) => p.id)
                archiveBlobs.set(hash, pdfBytes.slice())
                usedBlobHashes.add(hash)
                const appended = appendNode(sectionHistory, {
                  id: `${req.sectionId.slice(0, 8)}-${step.id}-in-${i}`,
                  label: 'Add moved page',
                  category: 'page',
                  timestamp: step.timestamp,
                  enabled: true,
                  pageIds: [res.inserted[0]],
                  prelude: [],
                  command: {
                    kind: 'insertDocument',
                    bytes: { __blob: hash },
                    password: '',
                    before: anchor,
                  },
                  blobHashes: [hash],
                })
                sectionHistory = appended.history
              }
              flushDeferredDeletes()
            }

            // 2) Pages moved OUT of this section -> deletePages (deferred if it would empty section temporarily).
            if (movedOut.length > 0) {
              const simSet = new Set(simPages)
              const exportDeleteIds = movedOut
                .map((pid) => liveToExport.get(pid))
                .filter((id): id is string => Boolean(id && simSet.has(id)))
              if (exportDeleteIds.length > 0) {
                if (exportDeleteIds.length >= simPages.length) {
                  deferredDeletes.push({
                    stepId: step.id,
                    label: exportDeleteIds.length > 1 ? 'Move pages out' : 'Move page out',
                    timestamp: step.timestamp,
                    exportIds: exportDeleteIds,
                  })
                } else {
                  const change = this.#engine.deletePages(exportDeleteIds) as PagesChange
                  simPages = change.pages.map((p) => p.id)
                  const appended = appendNode(sectionHistory, {
                    id: `${req.sectionId.slice(0, 8)}-${step.id}-out`,
                    label: exportDeleteIds.length > 1 ? 'Move pages out' : 'Move page out',
                    category: 'page',
                    timestamp: step.timestamp,
                    enabled: true,
                    pageIds: exportDeleteIds,
                    prelude: [],
                    command: { kind: 'deletePages', pageIds: exportDeleteIds },
                    blobHashes: [],
                  })
                  sectionHistory = appended.history
                }
              }
            }

            // 3) Pages reordered WITHIN this section -> movePages with safe targetOrder anchor!
            if (stayedIn.length > 0) {
              const simSet = new Set(simPages)
              const stayedSet = new Set(stayedIn)
              const exportStayedIds = stayedIn
                .map((pid) => liveToExport.get(pid))
                .filter((id): id is string => Boolean(id && simSet.has(id)))
              if (exportStayedIds.length > 0) {
                const anchor = findAnchorForInSectionMove(meta.targetOrder, stayedSet, simPages, liveToExport)
                const change = this.#engine.movePages(exportStayedIds, anchor) as PagesChange
                simPages = change.pages.map((p) => p.id)
                const appended = appendNode(sectionHistory, {
                  id: `${req.sectionId.slice(0, 8)}-${step.id}`,
                  label: step.label,
                  category: step.category as HistoryCategory,
                  timestamp: step.timestamp,
                  enabled: true,
                  pageIds: exportStayedIds,
                  prelude: [],
                  command: { kind: 'movePages', pageIds: exportStayedIds, before: anchor },
                  blobHashes: [],
                })
                sectionHistory = appended.history
              }
            }
            continue
          }

          if (!step.command) continue
          const cmd = step.command

          // Skip whole-document imports (they represent other PDF sections).
          if (cmd.kind === 'insertDocument' || cmd.kind === 'insertDocumentDetailed') {
            continue
          }

          // Blank / themed page insertion: allocate in scratch and track its new ObjId!
          if (cmd.kind === 'insertBlankPage' || cmd.kind === 'insertBlankPageWithTheme' || cmd.kind === 'insertThemedPage') {
            const beforeAnchor = resolveBefore(null, cmd.before, simPages, liveToExport)
            const beforeSet = new Set(simPages)
            const adjustedCmd = { ...cmd, before: beforeAnchor }
            const res = this.#execute(adjustedCmd)
            const afterPages = (this.#engine.pages() as PageSummary[]).map((p) => p.id)
            const inserted = afterPages.find((id) => !beforeSet.has(id))
            // Track live pageId if known on step.pageIds (dirtyPagesOfResult often includes it).
            const liveNewId = step.pageIds.find((pid) => !liveToExport.has(pid))
            if (inserted && liveNewId) liveToExport.set(liveNewId, inserted)
            simPages = afterPages
            if (inserted && step.serializedCommand) {
              const serialized = { ...(step.serializedCommand as Record<string, unknown>), before: beforeAnchor }
              const appended = appendNode(sectionHistory, {
                id: `${req.sectionId.slice(0, 8)}-${step.id}`,
                label: step.label,
                category: step.category as HistoryCategory,
                timestamp: step.timestamp,
                enabled: true,
                pageIds: [inserted],
                prelude: [],
                command: serialized,
                blobHashes: [...step.blobHashes],
              })
              sectionHistory = appended.history
              for (const h of step.blobHashes) usedBlobHashes.add(h)
            }
            void res
            continue
          }

          // Untracked movePages (no moveMeta): strictly remap against simPages so no foreign anchor leaks.
          if (cmd.kind === 'movePages') {
            const simSet = new Set(simPages)
            const exportIds = cmd.pageIds
              .map((pid) => liveToExport.get(pid))
              .filter((id): id is string => Boolean(id && simSet.has(id)))
            if (exportIds.length === 0) continue
            const anchor = resolveBefore(null, cmd.before, simPages, liveToExport, new Set(cmd.pageIds))
            if (cmd.before !== null && anchor === null) {
              // Cannot faithfully place moved page without knowing target section order; bail to safe baseline.
              return fallback()
            }
            const change = this.#engine.movePages(exportIds, anchor) as PagesChange
            simPages = change.pages.map((p) => p.id)
            const appended = appendNode(sectionHistory, {
              id: `${req.sectionId.slice(0, 8)}-${step.id}`,
              label: step.label,
              category: step.category as HistoryCategory,
              timestamp: step.timestamp,
              enabled: true,
              pageIds: exportIds,
              prelude: [],
              command: { kind: 'movePages', pageIds: exportIds, before: anchor },
              blobHashes: [],
            })
            sectionHistory = appended.history
            continue
          }

          // deletePages: only delete pages belonging to this section.
          if (cmd.kind === 'deletePages') {
            const simSet = new Set(simPages)
            const exportIds = cmd.pageIds
              .map((pid) => liveToExport.get(pid))
              .filter((id): id is string => Boolean(id && simSet.has(id)))
            if (exportIds.length === 0) continue
            if (exportIds.length >= simPages.length) {
              deferredDeletes.push({
                stepId: step.id,
                label: step.label,
                timestamp: step.timestamp,
                exportIds,
              })
              continue
            }
            const change = this.#engine.deletePages(exportIds) as PagesChange
            simPages = change.pages.map((p) => p.id)
            const appended = appendNode(sectionHistory, {
              id: `${req.sectionId.slice(0, 8)}-${step.id}`,
              label: step.label,
              category: step.category as HistoryCategory,
              timestamp: step.timestamp,
              enabled: true,
              pageIds: exportIds,
              prelude: [],
              command: { kind: 'deletePages', pageIds: exportIds },
              blobHashes: [],
            })
            sectionHistory = appended.history
            continue
          }

          // Generic commands: filter strictly to pages mapped to this section's current simPages.
          const simSet = new Set(simPages)
          const allowedLiveIds = new Set<string>()
          for (const [liveId, exportId] of liveToExport) {
            if (simSet.has(exportId)) allowedLiveIds.add(liveId)
          }

          const split = splitCommandForSection(cmd, allowedLiveIds)
          if (!split) continue

          const remappedCmd = remapPageIdsDeep(split, liveToExport)
          const remappedPreludes = (step.prelude ?? []).map((pre) => remapPageIdsDeep(pre, liveToExport))
          for (const pre of remappedPreludes) {
            this.#execute(pre)
          }
          this.#execute(remappedCmd)
          simPages = (this.#engine.pages() as PageSummary[]).map((p) => p.id)

          const serializedBase = step.serializedCommand
            ? splitCommandForSection(step.serializedCommand as Command, allowedLiveIds)
            : split
          if (serializedBase) {
            const remappedSerializedCmd = remapPageIdsDeep(serializedBase, liveToExport)
            const remappedSerializedPreludes = (step.serializedPrelude ?? []).map((pre) =>
              remapPageIdsDeep(pre, liveToExport),
            )
            const remappedPageIds = step.pageIds
              .filter((pid) => allowedLiveIds.has(pid))
              .map((pid) => liveToExport.get(pid) ?? pid)
            const appended = appendNode(sectionHistory, {
              id: `${req.sectionId.slice(0, 8)}-${step.id}`,
              label: step.label,
              category: step.category as HistoryCategory,
              timestamp: step.timestamp,
              enabled: true,
              pageIds: remappedPageIds,
              prelude: remappedSerializedPreludes,
              command: remappedSerializedCmd,
              blobHashes: [...step.blobHashes],
              ...(step.nonReplayable ? { nonReplayable: true } : {}),
            })
            sectionHistory = appended.history
            for (const h of step.blobHashes) usedBlobHashes.add(h)
          }
        }

        flushDeferredDeletes()

        // STRICT INVARIANT CHECK: exported page order & count MUST match expectedSectionPageIds 1:1!
        const expectedExportIds = req.expectedSectionPageIds.map((pid) => liveToExport.get(pid))
        if (
          deferredDeletes.length > 0 ||
          simPages.length !== req.expectedSectionPageIds.length ||
          expectedExportIds.some((exportId, index) => exportId !== simPages[index])
        ) {
          return fallback()
        }

        // Save directly from scratch so exported PDF's ObjIds match PieceInfo Original + History 100%!
        if (!req.includeHistory || this.#engine.hasSignedFields()) {
          return { bytes: this.#engine.save(req.optimize), usedFallbackBaseline: false }
        }

        const fingerprint = this.#engine.visibleFingerprint()
        const historyJson = new TextEncoder().encode(JSON.stringify(sectionHistory))
        this.#engine.beginPieceInfoSave(req.lastModified, fingerprint, historyJson, req.originalPdf)
        for (const hash of usedBlobHashes) {
          const bytes = archiveBlobs.get(hash)
          if (bytes) this.#engine.addPieceInfoBlob(hash, bytes)
        }
        const finalBytes = this.#engine.finishPieceInfoSave(req.optimize)
        return { bytes: finalBytes, usedFallbackBaseline: false }
      } finally {
        this.#engine.endScratch()
      }
    } catch {
      return fallback()
    }
  }

  static #transferablesOf(result: unknown): Transferable[] {
    if (result instanceof Uint8Array) return [result.buffer as ArrayBuffer]
    if (typeof result === 'object' && result !== null && 'bytes' in result && result.bytes instanceof Uint8Array) {
      return [result.bytes.buffer as ArrayBuffer]
    }
    if (typeof result === 'object' && result !== null && 'rgba' in result && result.rgba instanceof Uint8Array) {
      return [result.rgba.buffer as ArrayBuffer]
    }
    return []
  }
}
