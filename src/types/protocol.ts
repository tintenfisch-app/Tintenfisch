export type Priority = 'interactive' | 'visible' | 'prefetch'

export type XfaContent = 'absent' | 'hybrid' | 'dynamic'

export interface Opened {
  version: string
  byteLength: number
  objectCount: number
  pageCount: number
  repaired: boolean
  xfa: XfaContent
}

export type OpenResult = ({ status: 'opened' } & Opened) | { status: 'locked'; wrongPassword: boolean }

export interface PageSummary {
  id: string
  width: number
  height: number
  rotate: number
}

export interface TextPoint {
  line: number
  offset: number
}

export interface Highlight {
  x: number
  y: number
  width: number
  height: number
  angle: number
}

export type SelectionUnit = 'character' | 'word' | 'paragraph'

export interface TextSelection {
  anchor: TextPoint
  focus: TextPoint
  rects: Highlight[]
  text: string
}

export interface FindMatch {
  pageId: string
  rects: Highlight[]
}

export type BundledFamily = 'sans' | 'serif' | 'mono'

export type FontChoice =
  | { kind: 'document'; name: string }
  | { kind: 'bundled'; family: BundledFamily }
  | { kind: 'catalog'; key: string; source: 'fontsource' | 'fontshare'; id: string; family: string; weight: number; italic: boolean }

export interface TextStyle {
  font?: FontChoice
  bold?: boolean
  italic?: boolean
  size?: number
  color?: Rgb
}

export interface StyledRange extends TextStyle {
  start: number
  end: number
}

export interface ClusterStyle {
  resource: string | null
  font: string
  size: number
  bold: boolean
  italic: boolean
  color: Rgb | null
}

export interface ParagraphText {
  line: number
  clusters: string[]
  start: number
  styles: ClusterStyle[]
}

export interface PageFont {
  name: string
  font: string | null
  baseFont: string
  embedded: boolean
  family: BundledFamily
  bold: boolean
  italic: boolean
  weight: number | null
}

export type ClusterRange = [number, number]

export interface EditDraft {
  clusters: string[]
  caret: number
  dx: number
  dy: number
  width: number | null
  styles: StyledRange[]
  selection: ClusterRange | null
}

export interface NewTextDraft {
  x: number
  y: number
  text: string
  caret: number
  selection: ClusterRange | null
  family: BundledFamily
  catalog: string | null
  bold: boolean
  italic: boolean
  size: number
  color: Rgb
}

export interface EditPreview {
  caret: Highlight | null
  frame: Highlight
  selection: Highlight[]
}

export type TextMatchMode = 'exact' | 'pattern' | 'footerBand'

export interface TextMatchOptions {
  marginPt: number | null
  includeRules: boolean
  includeImages: boolean
}

export interface TextMatch {
  pageId: string
  lines: number[]
  frame: Highlight
  text: string
  rawText?: string
  style?: ClusterStyle | null
  ruleCount: number
  imageCount: number
  bandHeight: number | null
}

export interface TextMatchTarget {
  pageId: string
  lines: number[]
  includeRules: boolean
  includeImages: boolean
  bandHeight: number | null
}

export type TextAnchor = 'auto' | 'left' | 'center' | 'right'

export type TextReplaceMode =
  | { kind: 'full'; to: string }
  | { kind: 'substring'; find: string; to: string; caseSensitive: boolean }
  | { kind: 'pattern'; template: string }
  | { kind: 'exactPerTarget' }

export interface BulkTextTarget {
  pageId: string
  lines: number[]
  replacementText?: string | null
}

export interface BulkTextEditRequest {
  targets: BulkTextTarget[]
  replace?: { mode: TextReplaceMode; anchor: TextAnchor } | null
  style?: TextStyle | null
  offset?: [number, number] | null
  width?: number | null
}

export type Target = { kind: 'page'; pageId: string; top: number | null } | { kind: 'uri'; uri: string }

export interface Bookmark {
  id: string
  title: string
  target: Target | null
  open: boolean
  children: Bookmark[]
}

export interface DocumentLink {
  id: string
  rect: Box
  target: Target | null
}

export interface AddedLink {
  id: string
  dirtyPages: string[]
}

export interface Permissions {
  print: boolean
  printFaithful: boolean
  modify: boolean
  copy: boolean
  annotate: boolean
  fillForms: boolean
  assemble: boolean
}

export type EditRight = 'fillForms' | 'annotate' | 'designForms' | 'modifyContent' | 'assemble'

export interface ProtectionState {
  encrypted: boolean
  ownerRights: boolean
  permissions: Permissions
  withheld: EditRight[]
}

export type VectorDisplaySegment =
  | { kind: 'moveTo'; x: number; y: number }
  | { kind: 'lineTo'; x: number; y: number }
  | { kind: 'cubicTo'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { kind: 'close' }

export interface VectorShape {
  index: number
  frame: Highlight
  svgD: string
  segments: VectorDisplaySegment[]
  paint: 'stroke' | 'fill' | 'fillStroke'
  evenOdd: boolean
  strokeColor: Rgb | null
  fillColor: Rgb | null
  lineWidth: number
  dash: number[]
  shapeKind: 'line' | 'rect' | 'path'
  groupId: number
  isFormGroup: boolean
}

export interface VectorMatch {
  pageId: string
  index: number
}

export type VectorMatchScope = 'samePosition' | 'anywhere'
export type VectorMatchStrictness = 'exact' | 'sameShapeSize' | 'scaledShape'

export interface VectorMatchOptions {
  scope: VectorMatchScope
  strictness: VectorMatchStrictness
  positionTolerance: number
  pageIds: string[] | null
}

export interface VectorGroupMatch {
  pageId: string
  indices: number[]
  frame: Highlight
}

export interface AffineMatrix {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

export interface VectorStylePatch {
  strokeColor?: Rgb | null
  fillColor?: Rgb | null
  lineWidth?: number
  dash?: number[]
}

export interface VectorDeleteTarget {
  pageId: string
  indices: number[]
}

export interface InsertedImage {
  index: number
  dirtyPages: string[]
}

export interface ImageMatch {
  pageId: string
  index: number
}

export interface ImageMatchOptions {
  scope: VectorMatchScope
  positionTolerance: number
  pageIds: string[] | null
}

export interface ObjectTextTarget {
  pageId: string
  lines: number[]
}

export interface MixedObjectSelection {
  images: ImageMatch[]
  text: ObjectTextTarget[]
  vectors: VectorDeleteTarget[]
}

export interface ObjectMatchOptions {
  scope: VectorMatchScope
  positionTolerance: number
  vectorStrictness?: VectorMatchStrictness
  textMode?: 'exact' | 'pattern'
  pageIds: string[] | null
}

export interface ObjectGroupMatch {
  pageId: string
  images: number[]
  textLines: number[][]
  vectors: number[]
  frame: Highlight
}

export interface DocumentChange {
  dirtyPages: string[]
  uiState?: string | null
}

export interface PagesChange {
  pages: PageSummary[]
  dirtyPages: string[]
}

export type InsertResult = { status: 'inserted'; pages: PageSummary[]; inserted: string[] } | { status: 'locked'; wrongPassword: boolean }

export interface PageMapEntry {
  from: string
  to: string
}

export type InsertDetailedResult =
  | {
      status: 'inserted'
      pages: PageSummary[]
      inserted: string[]
      pageMap: PageMapEntry[]
      hasSignedFields: boolean
      hasPieceInfo: boolean
    }
  | { status: 'locked'; wrongPassword: boolean }

export interface InspectBlob {
  hash: string
  bytes: Uint8Array
}

export type InspectPdfResult =
  | { status: 'locked'; wrongPassword: boolean }
  | {
      status: 'ready'
      pageCount: number
      hasSignedFields: boolean
      pieceInfoMismatch: boolean
      pieceInfoLastModified: string | null
      pieceInfoBlobHashes: string[]
      hasPieceInfo: boolean
      historyJson: Uint8Array | null
      originalPdf: Uint8Array | null
      blobs: InspectBlob[]
      pageIds: string[]
    }

export interface SectionExportArg {
  title: string
  pageIds: string[]
}

export interface PieceInfoSectionOriginalPayload {
  id: string
  bytes: Uint8Array
}

export interface ScratchReplayStep {
  id: string
  label: string
  category: string
  timestamp: number
  enabled: boolean
  nonReplayable?: boolean
  /** Pre-rehydrated prelude commands (image bytes already PDF-native). */
  prelude?: Command[]
  /** Pre-rehydrated command (image bytes already PDF-native). */
  command?: Command
  /** Original serialized prelude (with blob refs) for embedding in history JSON. */
  serializedPrelude?: unknown[]
  /** Original serialized command (with blob refs) for embedding in history JSON. */
  serializedCommand?: unknown
  pageIds: string[]
  blobHashes: string[]
  /** For tracked cross-section/in-section movePages steps in session history. */
  kind: 'direct' | 'move' | 'insertBlank'
  moveMeta?: {
    movedPageIds: string[]
    fromSectionByPage: Record<string, string>
    toSectionId: string
    beforePageId: string | null
    targetOrder: string[]
    sourceOrders: Record<string, string[]>
    pagePdfBlobs?: Record<string, string>
  }
}

export interface SectionExportRequest {
  sectionId: string
  originalPdf: Uint8Array
  /** Already-normalized prior history JSON (serialized StoredHistory v2). */
  priorHistoryJson: string
  /** Enabled active-path nodes from priorHistory (used to reconstruct exact tip PageIds in scratch). */
  priorActiveSteps: Array<{
    prelude: Command[]
    command: Command
    nonReplayable?: boolean
  }>
  /** Active-path session steps to fold onto this section's standalone history. */
  sessionSteps: ScratchReplayStep[]
  /** Session PageId -> source PDF PageId (inverse of sessionPageMap). */
  initialLiveToExport: Array<[string, string]>
  /** Live section pageIds in exact expected exported order. */
  expectedSectionPageIds: string[]
  /** Section IDs owned by other PDFs (for filtering commands without moveMeta). */
  initialSessionPageIds: string[]
  /** All font replacements to register in scratch before replay. */
  fonts: Array<{ key: string; bytes: Uint8Array }>
  /** Archive blobs (AVIF/PDF/font) keyed by hash for embedding in PieceInfo /Blobs. */
  archiveBlobs: PieceInfoBlobPayload[]
  /** Move snapshot PDF bytes keyed by blob hash (for moved-in pages). */
  moveSnapshotBlobs: PieceInfoBlobPayload[]
  /** Expected fallback extracted PDF bytes (in case exact replay cannot match). */
  fallbackPageIds: string[]
  lastModified: string
  optimize: boolean
  includeHistory: boolean
}

export interface SectionExportResult {
  bytes: Uint8Array
  usedFallbackBaseline: boolean
}

export type Point = [number, number]

export type MarkupRequest =
  | { kind: 'highlight'; anchor: [number, number]; focus: [number, number] }
  | { kind: 'note'; at: Point; text: string }
  | { kind: 'ink'; strokes: Point[][] }
  | { kind: 'rectangle'; from: Point; to: Point }
  | { kind: 'ellipse'; from: Point; to: Point }
  | { kind: 'arrow'; from: Point; to: Point }
  | { kind: 'stamp'; at: Point; label: string }
  | { kind: 'textBox'; from: Point; to: Point; text: string }
  | { kind: 'redactArea'; from: Point; to: Point }
  | { kind: 'redactText'; anchor: [number, number]; focus: [number, number] }

export type Rgb = [number, number, number]

export interface SignatureInfo {
  fieldId: string
  fieldName: string
  signer: string | null
  signedAt: string
  reason: string
  status: 'intact' | 'broken' | 'unsupported'
  problem: string | null
  identity: SignerIdentity | null
  identityProblem: string | null
  changedAfter: boolean
}

export type SignerIdentity = 'expired' | 'notYetValid' | 'unverified'


export interface CertificateSummary {
  signer: string
  validFrom: number
  validUntil: number
  validity: 'current' | 'expired' | 'notYetValid'
}

export interface SigningRequest {
  fieldId: string
  certificate: Uint8Array
  password: string
  reason: string
  location: string
}

export type SignatureMarkRequest =
  | { kind: 'ink'; strokes: Point[][]; penWidth: number; color: Rgb }
  | { kind: 'image'; width: number; height: number; rgba: Uint8Array }

export interface MarkupStyleRequest {
  color: Rgb
  width: number
  author: string
  date: string
}

export interface Comment {
  id: string
  pageId: string
  subtype: string
  contents: string
  author: string
  date: string
  rect: { x: number; y: number; width: number; height: number }
  color: Rgb | null
}

export interface AddedComment {
  id: string
  dirtyPages: string[]
}

export type FieldKind = 'text' | 'checkbox' | 'radio' | 'button' | 'combo' | 'list' | 'signature'

export interface FormWidget {
  id: string
  pageId: string
  rect: { x: number; y: number; width: number; height: number }
  onState: string | null
}

export interface FormField {
  id: string
  name: string
  partialName: string
  kind: FieldKind
  multiline: boolean
  password: boolean
  maxLength: number | null
  editable: boolean
  readOnly: boolean
  required: boolean
  text: string
  on: string | null
  chosen: string[]
  options: { value: string; label: string }[]
  widgets: FormWidget[]
}

export type NewFieldKind = 'text' | 'multiline' | 'checkbox' | 'radio' | 'combo' | 'list'

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface NewFieldRequest {
  kind: NewFieldKind
  name: string
  rect: Box
  options: string[]
}

export interface FieldProperties {
  name: string
  required: boolean
  readOnly: boolean
  multiline: boolean
  options: string[]
}

export interface AddedField {
  fieldId: string
  dirtyPages: string[]
}

export type FieldInput =
  | { kind: 'text'; text: string }
  | { kind: 'checked'; checked: boolean }
  | { kind: 'radio'; widget: string }
  | { kind: 'choices'; choices: string[] }

export interface TileRequest {
  pageId: string
  scale: number
  x: number
  y: number
  width: number
  height: number
}

export interface RenderedTile {
  width: number
  height: number
  rgba: Uint8Array
}

export interface PieceInfoBlobPayload {
  hash: string
  bytes: Uint8Array
}

export interface PieceInfoMeta {
  lastModified: string
  version: number
  fingerprint: string
  blobHashes: string[]
  hasSections?: boolean
  sectionIds?: string[]
}

export type Command =
  | { kind: 'open'; bytes: Uint8Array }
  | { kind: 'unlock'; password: string }
  | { kind: 'pages' }
  | ({ kind: 'renderTile' } & TileRequest)
  | { kind: 'save'; optimize: boolean }
  | { kind: 'hasSignedFields' }
  | { kind: 'visibleFingerprint' }
  | { kind: 'saveWithoutPieceInfo'; optimize: boolean }
  | {
      kind: 'saveWithPieceInfo'
      optimize: boolean
      lastModified: string
      fingerprint: string
      historyJson: Uint8Array
      originalPdf: Uint8Array
      blobs: PieceInfoBlobPayload[]
      sectionsJson?: Uint8Array
      sectionOriginals?: PieceInfoSectionOriginalPayload[]
    }
  | { kind: 'readPieceInfoMeta' }
  | { kind: 'readPieceInfoHistory' }
  | { kind: 'readPieceInfoOriginal' }
  | { kind: 'readPieceInfoBlob'; hash: string }
  | { kind: 'readPieceInfoSections' }
  | { kind: 'readPieceInfoSectionOriginal'; sectionId: string }
  | { kind: 'insertDocumentDetailed'; bytes: Uint8Array; password: string; before: string | null; sectionTitle: string | null }
  | { kind: 'extractMergedWithSections'; sections: SectionExportArg[]; optimize: boolean }
  | { kind: 'inspectPdfBytes'; bytes: Uint8Array; password: string }
  | {
      kind: 'attachPieceInfoToPdf'
      pdfBytes: Uint8Array
      lastModified: string
      historyJson: Uint8Array
      originalPdf: Uint8Array
      blobs: PieceInfoBlobPayload[]
      optimize: boolean
    }
  | ({ kind: 'buildSectionExport' } & SectionExportRequest)
  | { kind: 'hitText'; pageId: string; x: number; y: number }
  | { kind: 'hitDraft'; pageId: string; x: number; y: number }
  | { kind: 'textBlocks'; pageId: string }
  | { kind: 'selectText'; pageId: string; anchor: TextPoint; focus: TextPoint; unit: SelectionUnit }
  | { kind: 'find'; query: string }
  | { kind: 'paragraphText'; pageId: string; line: number }
  | { kind: 'previewEdit'; pageId: string; line: number; draft: EditDraft }
  | { kind: 'previewNewText'; pageId: string; draft: NewTextDraft }
  | { kind: 'pageFonts'; pageId: string }
  | { kind: 'registerFontReplacement'; key: string; bytes: Uint8Array }
  | { kind: 'images'; pageId: string }
  | { kind: 'setFocusedImage'; pageId: string | null; index: number | null }
  | { kind: 'matchingImages'; pageId: string; index: number }
  | { kind: 'insertImage'; pageId: string; bytes: Uint8Array; x: number; y: number }
  | { kind: 'moveImage'; pageId: string; index: number; frame: Highlight }
  | { kind: 'replaceImage'; pageId: string; index: number; bytes: Uint8Array }
  | { kind: 'deleteImage'; pageId: string; index: number }
  | { kind: 'deleteMatchingImages'; pageId: string; index: number }
  | { kind: 'matchingImagesWithOptions'; pageId: string; index: number; options: ImageMatchOptions }
  | { kind: 'deleteImagesMany'; targets: ImageMatch[] }
  | { kind: 'moveImagesMany'; targets: ImageMatch[]; dx: number; dy: number }
  | { kind: 'replaceImagesMany'; targets: ImageMatch[]; bytes: Uint8Array }
  | { kind: 'deleteObjects'; selection: MixedObjectSelection }
  | { kind: 'moveObjects'; selection: MixedObjectSelection; dx: number; dy: number }
  | { kind: 'matchingObjectGroups'; pageId: string; selection: MixedObjectSelection; options: ObjectMatchOptions }
  | { kind: 'vectors'; pageId: string }
  | { kind: 'matchingVectors'; pageId: string; index: number }
  | { kind: 'matchingVectorGroups'; pageId: string; indices: number[]; options: VectorMatchOptions }
  | { kind: 'transformVectors'; pageId: string; indices: number[]; matrix: AffineMatrix }
  | { kind: 'transformVectorsMany'; targets: VectorDeleteTarget[]; matrix: AffineMatrix }
  | { kind: 'restyleVectors'; pageId: string; indices: number[]; style: VectorStylePatch }
  | { kind: 'restyleVectorsMany'; targets: VectorDeleteTarget[]; style: VectorStylePatch }
  | { kind: 'reshapeVector'; pageId: string; index: number; segments: VectorDisplaySegment[] }
  | { kind: 'reorderVectors'; pageId: string; indices: number[]; order: 'front' | 'back' }
  | { kind: 'deleteVectors'; targets: VectorDeleteTarget[] }
  | { kind: 'exportVectorsSvg'; pageId: string; indices: number[] }
  | { kind: 'insertSvg'; pageId: string; svg: string; x: number; y: number }
  | { kind: 'replaceVectorsWithSvg'; pageId: string; indices: number[]; svg: string }
  | { kind: 'outline' }
  | { kind: 'protection' }
  | { kind: 'grantOwnerRights'; password: string }
  | { kind: 'protect'; userPassword: string; ownerPassword: string; permissions: Permissions; entropy: Uint8Array }
  | { kind: 'unprotect' }
  | { kind: 'addBookmark'; parent: string | null; index: number; title: string; target: Target | null }
  | { kind: 'renameBookmark'; bookmarkId: string; title: string }
  | { kind: 'retargetBookmark'; bookmarkId: string; target: Target }
  | { kind: 'moveBookmark'; bookmarkId: string; parent: string | null; index: number }
  | { kind: 'deleteBookmark'; bookmarkId: string }
  | { kind: 'links'; pageId: string }
  | { kind: 'addLink'; pageId: string; rect: Box; target: Target }
  | { kind: 'updateLink'; pageId: string; linkId: string; rect: Box; target: Target }
  | { kind: 'commitEdit'; uiState: string }
  | { kind: 'cancelEdit' }
  | { kind: 'matchingText'; pageId: string; line: number; mode: TextMatchMode; options: TextMatchOptions }
  | { kind: 'paragraphInfo'; pageId: string; line: number }
  | { kind: 'textParagraphs'; pageId: string }
  | { kind: 'deleteTextMatches'; targets: TextMatchTarget[] }
  | { kind: 'previewBulkText'; request: BulkTextEditRequest }
  | { kind: 'clearBulkPreview' }
  | { kind: 'editTextMatches'; request: BulkTextEditRequest }
  | { kind: 'rotatePages'; pageIds: string[]; quarterTurns: number }
  | { kind: 'deletePages'; pageIds: string[] }
  | { kind: 'movePages'; pageIds: string[]; before: string | null }
  | { kind: 'insertBlankPage'; before: string | null; width: number; height: number }
  | { kind: 'insertDocument'; bytes: Uint8Array; password: string; before: string | null }
  | { kind: 'extractPages'; pageIds: string[] }
  | { kind: 'comments' }
  | { kind: 'addMarkup'; pageId: string; markup: MarkupRequest; style: MarkupStyleRequest }
  | { kind: 'deleteComment'; pageId: string; commentId: string }
  | { kind: 'setCommentContents'; commentId: string; contents: string; date: string }
  | { kind: 'applyRedactions' }
  | { kind: 'fields' }
  | { kind: 'setField'; fieldId: string; input: FieldInput }
  | { kind: 'addField'; pageId: string; field: NewFieldRequest }
  | { kind: 'setFieldProperties'; fieldId: string; properties: FieldProperties }
  | { kind: 'moveWidget'; pageId: string; widgetId: string; rect: Box }
  | { kind: 'deleteField'; fieldId: string }
  | { kind: 'addSignature'; pageId: string; rect: Box; name: string; mark: SignatureMarkRequest }
  | { kind: 'inspectCertificate'; certificate: Uint8Array; password: string; now: number }
  | ({ kind: 'signField'; date: string } & SigningRequest)
  | { kind: 'signatures'; now: number }
  | { kind: 'themeCatalog' }
  | { kind: 'documentTheme' }
  | { kind: 'applyTheme'; request: ApplyThemeRequest }
  | { kind: 'setPageThemeRole'; request: SetPageThemeRoleRequest }
  | { kind: 'setCustomBackground'; name: string; bytes: Uint8Array; fit: BackgroundFit; scope: ThemeScope; pageIds: string[] | null; opacity: number; blend: ThemeBlend; removeWhiteBackdrop: boolean }
  | { kind: 'removeTheme'; pageIds: string[] | null }
  | { kind: 'insertBlankPageWithTheme'; before: string | null; width: number; height: number; inheritTheme: boolean }
  | { kind: 'insertThemedPage'; before: string | null; width: number; height: number; role: ThemeRole; themeId: string | null; variantId: string | null }
  | { kind: 'undo' }
  | { kind: 'redo' }

export interface Results {
  open: OpenResult
  unlock: OpenResult
  pages: PageSummary[]
  renderTile: RenderedTile
  save: Uint8Array
  hasSignedFields: boolean
  visibleFingerprint: string
  saveWithoutPieceInfo: Uint8Array
  saveWithPieceInfo: Uint8Array
  readPieceInfoMeta: PieceInfoMeta | null
  readPieceInfoHistory: Uint8Array | null
  readPieceInfoOriginal: Uint8Array | null
  readPieceInfoBlob: Uint8Array | null
  readPieceInfoSections: Uint8Array | null
  readPieceInfoSectionOriginal: Uint8Array | null
  insertDocumentDetailed: InsertDetailedResult
  extractMergedWithSections: Uint8Array
  inspectPdfBytes: InspectPdfResult
  attachPieceInfoToPdf: Uint8Array
  buildSectionExport: SectionExportResult
  hitText: TextPoint | null
  hitDraft: number | null
  textBlocks: Highlight[]
  selectText: TextSelection
  find: FindMatch[]
  paragraphText: ParagraphText
  previewEdit: EditPreview
  previewNewText: EditPreview
  pageFonts: PageFont[]
  registerFontReplacement: void
  images: Highlight[]
  setFocusedImage: DocumentChange
  matchingImages: ImageMatch[]
  insertImage: InsertedImage
  moveImage: DocumentChange
  replaceImage: DocumentChange
  deleteImage: DocumentChange
  deleteMatchingImages: DocumentChange
  matchingImagesWithOptions: ImageMatch[]
  deleteImagesMany: DocumentChange
  moveImagesMany: DocumentChange
  replaceImagesMany: DocumentChange
  deleteObjects: DocumentChange
  moveObjects: DocumentChange
  matchingObjectGroups: ObjectGroupMatch[]
  vectors: VectorShape[]
  matchingVectors: VectorMatch[]
  matchingVectorGroups: VectorGroupMatch[]
  transformVectors: DocumentChange
  transformVectorsMany: DocumentChange
  restyleVectors: DocumentChange
  restyleVectorsMany: DocumentChange
  reshapeVector: DocumentChange
  reorderVectors: DocumentChange
  deleteVectors: DocumentChange
  exportVectorsSvg: string
  insertSvg: DocumentChange
  replaceVectorsWithSvg: DocumentChange
  outline: Bookmark[]
  protection: ProtectionState
  grantOwnerRights: boolean
  protect: undefined
  unprotect: undefined
  addBookmark: string
  renameBookmark: undefined
  retargetBookmark: undefined
  moveBookmark: undefined
  deleteBookmark: undefined
  links: DocumentLink[]
  addLink: AddedLink
  updateLink: DocumentChange
  commitEdit: DocumentChange
  cancelEdit: undefined
  matchingText: TextMatch[]
  paragraphInfo: TextMatch
  textParagraphs: TextMatch[]
  deleteTextMatches: DocumentChange
  previewBulkText: DocumentChange
  clearBulkPreview: DocumentChange
  editTextMatches: DocumentChange
  rotatePages: PagesChange
  deletePages: PagesChange
  movePages: PagesChange
  insertBlankPage: PagesChange
  insertDocument: InsertResult
  extractPages: Uint8Array
  comments: Comment[]
  addMarkup: AddedComment
  deleteComment: DocumentChange
  setCommentContents: DocumentChange
  applyRedactions: DocumentChange
  fields: FormField[]
  setField: DocumentChange
  addField: AddedField
  setFieldProperties: DocumentChange
  moveWidget: DocumentChange
  deleteField: DocumentChange
  addSignature: AddedField
  inspectCertificate: CertificateSummary
  signField: Uint8Array
  signatures: SignatureInfo[]
  themeCatalog: ThemeDefinition[]
  documentTheme: DocumentThemeState
  applyTheme: ThemeChangeReply
  setPageThemeRole: ThemeChangeReply
  setCustomBackground: ThemeChangeReply
  removeTheme: ThemeChangeReply
  insertBlankPageWithTheme: ThemedPageInsertedReply
  insertThemedPage: ThemedPageInsertedReply
  undo: DocumentChange
  redo: DocumentChange
}

export type ThemeRole = 'cover' | 'divider' | 'content' | 'closing'
export type ThemeBlend = 'behind' | 'multiply'
export type BackgroundFit = 'cover' | 'contain' | 'stretch'
export type ThemeScope = 'all' | 'firstPageCover' | 'pages'

export interface ThemeMargins {
  top: number
  right: number
  bottom: number
  left: number
}

export interface ThemePalette {
  primary: Rgb
  secondary: Rgb
  accent: Rgb
  dark: Rgb
  surface: Rgb
  ink: Rgb
  muted: Rgb
}

export interface ThemeFontSpec {
  family: BundledFamily
  bold: boolean
  italic: boolean
}

export interface ThemeFonts {
  heading: ThemeFontSpec
  body: ThemeFontSpec
}

export interface ThemeVariant {
  id: string
  name: string
  palette: ThemePalette
}

export interface ThemeDefinition {
  id: string
  name: string
  description: string
  defaultVariant: string
  hasTexture: boolean
  margins: ThemeMargins
  coverMargins: ThemeMargins
  fonts: ThemeFonts
  variants: ThemeVariant[]
}

export interface ThemeConfig {
  themeId: string
  variantId: string
  palette: ThemePalette
  fonts: ThemeFonts
  margins: ThemeMargins
  opacity: number
  blend: ThemeBlend
  texture: boolean
  firstPageCover: boolean
  isCustom: boolean
  customName: string | null
  fit: BackgroundFit | null
}

export interface PageThemeInfo {
  pageId: string
  role: ThemeRole
  effectiveThemeId: string | null
  effectiveVariantId: string | null
  opacity: number
  blend: ThemeBlend
  texture: boolean
  fit: BackgroundFit
  isCustom: boolean
  hidden: boolean
  hasOverride: boolean
  hasThemeLayer: boolean
  backdropKind: 'none' | 'whiteRect' | 'fullPageImage'
}

export interface DocumentThemeState {
  defaultTheme: ThemeConfig | null
  pages: PageThemeInfo[]
}

export interface ApplyThemeRequest {
  themeId: string
  variantId: string
  scope: ThemeScope
  pageIds?: string[]
  role?: ThemeRole
  opacity: number
  blend: ThemeBlend
  texture: boolean
  removeWhiteBackdrop?: boolean
}

export interface SetPageThemeRoleRequest {
  pageId: string
  role: ThemeRole
  hidden?: boolean
  opacity?: number
  blend?: ThemeBlend
  texture?: boolean
}

export interface ThemeChangeReply {
  dirtyPages: string[]
  state: DocumentThemeState
}

export interface ThemedPageInsertedReply {
  pagesChange: PagesChange
  insertedPageId: string
  state: DocumentThemeState
}

export interface Scheduling {
  priority: Priority
  group?: string
}

export type Request = Command & Scheduling & { id: number }

export interface Cancel {
  kind: 'cancel'
  ids: number[]
}

export type WorkerMessage = Request | Cancel

export type Response =
  | { id: number; ok: true; result: unknown; revision: string }
  | { id: number; ok: false; error: string; cancelled?: boolean }
