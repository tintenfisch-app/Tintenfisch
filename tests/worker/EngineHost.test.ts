import { describe, expect, it } from 'vitest'
import { EngineHost, type EngineBackend, type FontFetcher } from '@/worker/EngineHost.ts'
import type { Request } from '@/types/protocol.ts'

function backend(overrides: Partial<EngineBackend> = {}): EngineBackend {
  return {
    open: (bytes: Uint8Array) => ({ byteLength: bytes.length }),
    unlock: () => ({ status: 'locked', wrongPassword: true }),
    pages: () => [{ id: '3-0', width: 612, height: 792, rotate: 0 }],
    renderTile: () =>
      ({ width: 2, height: 1, takePixels: () => new Uint8Array(8), free: () => {} }) as unknown as ReturnType<EngineBackend['renderTile']>,
    save: () => new Uint8Array([37, 80, 68, 70]),
    hasSignedFields: () => false,
    visibleFingerprint: () => 'fp',
    saveWithoutPieceInfo: () => new Uint8Array([37, 80, 68, 70]),
    beginPieceInfoSave: () => {},
    addPieceInfoBlob: () => {},
    finishPieceInfoSave: () => new Uint8Array([37, 80, 68, 70]),
    readPieceInfoMeta: () => null,
    readPieceInfoHistory: () => undefined,
    readPieceInfoOriginal: () => undefined,
    readPieceInfoBlob: () => undefined,
    setPieceInfoSectionsJson: () => {},
    addPieceInfoSectionOriginal: () => {},
    readPieceInfoSections: () => undefined,
    readPieceInfoSectionOriginal: () => undefined,
    insertDocumentDetailed: () => ({ status: 'locked', wrongPassword: false }),
    extractMergedWithSections: () => new Uint8Array([37, 80]),
    inspectPdfBytes: () => ({ status: 'locked', wrongPassword: false }),
    attachPieceInfoToPdf: () => new Uint8Array([37, 80, 68, 70]),
    beginScratch: () => [],
    endScratch: () => {},
    hitText: () => ({ line: 0, offset: 2 }),
    textBlocks: () => [],
    hitDraft: () => null,
    selectText: () => ({ anchor: { line: 0, offset: 0 }, focus: { line: 0, offset: 2 }, rects: [], text: 'ab' }),
    find: () => [],
    paragraphText: () => ({ line: 0, clusters: ['a', 'b'], start: 0, styles: [] }),
    previewEdit: () => ({ caret: null, frame: { x: 1, y: 2, width: 50, height: 10, angle: 0 } }),
    previewNewText: () => ({ caret: null, frame: { x: 1, y: 2, width: 50, height: 10, angle: 0 }, selection: [] }),
    pageFonts: () => [{ name: 'F1', font: 'Helvetica' }],
    registerFontReplacement: () => {},
    images: () => [],
    setFocusedImage: () => ({ dirtyPages: [] }),
    matchingImages: () => [],
    insertImage: () => ({ index: 0, dirtyPages: ['3-0'] }),
    moveImage: () => ({ dirtyPages: ['3-0'] }),
    replaceImage: () => ({ dirtyPages: ['3-0'] }),
    deleteImage: () => ({ dirtyPages: ['3-0'] }),
    deleteMatchingImages: () => ({ dirtyPages: ['3-0'] }),
    matchingImagesWithOptions: () => [],
    deleteImagesMany: () => ({ dirtyPages: ['3-0'] }),
    moveImagesMany: () => ({ dirtyPages: ['3-0'] }),
    replaceImagesMany: () => ({ dirtyPages: ['3-0'] }),
    deleteObjects: () => ({ dirtyPages: ['3-0'] }),
    moveObjects: () => ({ dirtyPages: ['3-0'] }),
    matchingObjectGroups: () => [],
    vectors: () => [],
    matchingVectors: () => [],
    matchingVectorGroups: () => [],
    transformVectors: () => ({ dirtyPages: ['3-0'] }),
    transformVectorsMany: () => ({ dirtyPages: ['3-0'] }),
    restyleVectors: () => ({ dirtyPages: ['3-0'] }),
    restyleVectorsMany: () => ({ dirtyPages: ['3-0'] }),
    reshapeVector: () => ({ dirtyPages: ['3-0'] }),
    reorderVectors: () => ({ dirtyPages: ['3-0'] }),
    deleteVectors: () => ({ dirtyPages: ['3-0'] }),
    exportVectorsSvg: () => '<svg></svg>',
    insertSvg: () => ({ dirtyPages: ['3-0'] }),
    replaceVectorsWithSvg: () => ({ dirtyPages: ['3-0'] }),
    outline: () => [],
    protection: () => ({ encrypted: false, ownerRights: true, permissions: {} }),
    grantOwnerRights: () => true,
    protect: () => {},
    unprotect: () => {},
    addBookmark: () => '40-0',
    renameBookmark: () => {},
    retargetBookmark: () => {},
    moveBookmark: () => {},
    deleteBookmark: () => {},
    links: () => [],
    addLink: () => ({ id: '41-0', dirtyPages: ['3-0'] }),
    updateLink: () => ({ dirtyPages: ['3-0'] }),
    commitEdit: () => ({ dirtyPages: ['3-0'] }),
    cancelEdit: () => {},
    matchingText: () => [],
    paragraphInfo: () => ({ pageId: '3-0', lines: [0], frame: { x: 0, y: 0, width: 10, height: 10, angle: 0 }, text: '', ruleCount: 0, imageCount: 0, bandHeight: null }),
    textParagraphs: () => [],
    deleteTextMatches: () => ({ dirtyPages: ['3-0'] }),
    previewBulkText: () => ({ dirtyPages: ['3-0'] }),
    clearBulkPreview: () => ({ dirtyPages: [] }),
    editTextMatches: () => ({ dirtyPages: ['3-0'] }),
    undo: () => ({ dirtyPages: ['3-0'], uiState: '{}' }),
    redo: () => ({ dirtyPages: [] }),
    rotatePages: () => ({ pages: [], dirtyPages: [] }),
    deletePages: () => ({ pages: [], dirtyPages: [] }),
    movePages: () => ({ pages: [], dirtyPages: [] }),
    insertBlankPage: () => ({ pages: [], dirtyPages: [] }),
    insertDocument: () => ({ status: 'locked', wrongPassword: false }),
    extractPages: () => new Uint8Array([37, 80]),
    comments: () => [],
    addMarkup: () => ({ id: '20-0', dirtyPages: ['3-0'] }),
    deleteComment: () => ({ dirtyPages: ['3-0'] }),
    setCommentContents: () => ({ dirtyPages: [] }),
    applyRedactions: () => ({ dirtyPages: ['3-0'] }),
    addInkSignature: () => ({ fieldId: '70-0', dirtyPages: ['3-0'] }),
    addImageSignature: () => ({ fieldId: '71-0', dirtyPages: ['3-0'] }),
    inspectCertificate: () => ({ signer: 'Ada Lovelace', validFrom: 0, validUntil: 1, validity: 'expired' }),
    signField: () => new Uint8Array([37, 80, 68, 70]),
    signatures: () => [],
    themeCatalog: () => [],
    documentTheme: () => ({ defaultTheme: null, pages: [] }),
    applyTheme: () => ({ dirtyPages: ['3-0'], state: { defaultTheme: null, pages: [] } }),
    setPageThemeRole: () => ({ dirtyPages: ['3-0'], state: { defaultTheme: null, pages: [] } }),
    setCustomBackground: () => ({ dirtyPages: ['3-0'], state: { defaultTheme: null, pages: [] } }),
    removeTheme: () => ({ dirtyPages: ['3-0'], state: { defaultTheme: null, pages: [] } }),
    insertBlankPageWithTheme: () => ({ pagesChange: { pages: [], dirtyPages: [] }, insertedPageId: '99-0', state: { defaultTheme: null, pages: [] } }),
    insertThemedPage: () => ({ pagesChange: { pages: [], dirtyPages: [] }, insertedPageId: '100-0', state: { defaultTheme: null, pages: [] } }),
    fields: () => [],
    setField: () => ({ dirtyPages: ['3-0'] }),
    addField: () => ({ fieldId: '90-0', dirtyPages: ['3-0'] }),
    setFieldProperties: () => ({ dirtyPages: ['3-0'] }),
    moveWidget: () => ({ dirtyPages: ['3-0'] }),
    deleteField: () => ({ dirtyPages: ['3-0'] }),
    revision: () => '4.0',
    missingFontFiles: () => [],
    registerFont: () => {},
    ...overrides,
  }
}

const noFonts: FontFetcher = async () => undefined

const tile = (id: number): Request => ({ id, priority: 'visible', kind: 'renderTile', pageId: '3-0', scale: 1, x: 0, y: 0, width: 2, height: 1 })

describe('EngineHost', () => {
  it('answers a command with the engine result under the request id', () => {
    const { response, transfer } = new EngineHost(backend(), noFonts).handle({ id: 7, priority: 'interactive', kind: 'open', bytes: new Uint8Array(3) })
    expect(response).toEqual({ id: 7, ok: true, result: { byteLength: 3 }, revision: '4.0' })
    expect(transfer).toEqual([])
  })

  it('returns tile pixels as a transferable buffer', () => {
    const { response, transfer } = new EngineHost(backend(), noFonts).handle({
      id: 4,
      priority: 'visible',
      kind: 'renderTile',
      pageId: '3-0',
      scale: 2,
      x: 0,
      y: 0,
      width: 2,
      height: 1,
    })
    expect(response.ok && response.result).toMatchObject({ width: 2, height: 1 })
    expect(transfer).toHaveLength(1)
  })

  it('transfers saved bytes back instead of copying them', () => {
    const { transfer } = new EngineHost(backend(), noFonts).handle({ id: 9, priority: 'interactive', kind: 'save', optimize: false })
    expect(transfer).toHaveLength(1)
  })

  it('passes an edit preview through to the engine', () => {
    const calls: unknown[][] = []
    const host = new EngineHost(
      backend({
        previewEdit: (...args: unknown[]) => {
          calls.push(args)
          return null
        },
      }),
      noFonts,
    )
    const draft = { clusters: ['n', 'e', 'w'], caret: 1, dx: 4, dy: 0, width: null, styles: [{ start: 0, end: 2, bold: true }], selection: [0, 2] as [number, number] }
    host.handle({ id: 3, priority: 'interactive', kind: 'previewEdit', pageId: '3-0', line: 2, draft })
    expect(calls).toEqual([['3-0', 2, draft]])
  })

  it('turns an engine failure into an error response instead of throwing', () => {
    const host = new EngineHost(
      backend({
        open: () => {
          throw new Error('not a PDF file')
        },
      }),
      noFonts,
    )
    const { response } = host.handle({ id: 8, priority: 'interactive', kind: 'open', bytes: new Uint8Array(0) })
    expect(response).toEqual({ id: 8, ok: false, error: 'not a PDF file' })
  })

  it('fetches a missing font once before a page needs it and registers it', async () => {
    const fetched: string[] = []
    const registered: Array<[string, number]> = []
    const host = new EngineHost(
      backend({
        missingFontFiles: () => (registered.length === 0 ? ['NotoSansCJK-Subset.otf'] : []),
        registerFont: (fileName: string, bytes: Uint8Array) => {
          registered.push([fileName, bytes.length])
        },
      }),
      async (fileName) => {
        fetched.push(fileName)
        return new Uint8Array(5)
      },
    )
    await Promise.all([host.prepare(tile(1)), host.prepare(tile(2))])
    await host.prepare(tile(3))
    expect(fetched).toEqual(['NotoSansCJK-Subset.otf'])
    expect(registered).toEqual([['NotoSansCJK-Subset.otf', 5]])
  })

  it('only looks for missing fonts before rendering and survives a failed download', async () => {
    const asked: string[] = []
    const host = new EngineHost(
      backend({
        missingFontFiles: (pageId: string) => {
          asked.push(pageId)
          return ['NotoSansCJK-Subset.otf']
        },
        registerFont: () => {
          throw new Error('not reached')
        },
      }),
      async () => {
        throw new Error('offline')
      },
    )
    await host.prepare({ id: 1, priority: 'interactive', kind: 'pages' })
    expect(asked).toEqual([])
    await expect(host.prepare(tile(2))).resolves.toBeUndefined()
    expect(asked).toEqual(['3-0'])
  })
})
