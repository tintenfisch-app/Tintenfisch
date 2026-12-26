import type { Engine } from '@wasm/tintenfisch_wasm.js'
import type { Command, RenderedTile, Request, Response } from '@/types/protocol.ts'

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
        return this.#engine.finishPieceInfoSave(command.optimize)
      case 'readPieceInfoMeta':
        return this.#engine.readPieceInfoMeta()
      case 'readPieceInfoHistory':
        return this.#engine.readPieceInfoHistory() ?? null
      case 'readPieceInfoOriginal':
        return this.#engine.readPieceInfoOriginal() ?? null
      case 'readPieceInfoBlob':
        return this.#engine.readPieceInfoBlob(command.hash) ?? null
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

  static #transferablesOf(result: unknown): Transferable[] {
    if (result instanceof Uint8Array) return [result.buffer as ArrayBuffer]
    if (typeof result === 'object' && result !== null && 'rgba' in result && result.rgba instanceof Uint8Array) {
      return [result.rgba.buffer as ArrayBuffer]
    }
    return []
  }
}
