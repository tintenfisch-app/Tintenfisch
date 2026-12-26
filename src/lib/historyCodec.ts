import type { Command, MarkupRequest } from '@/types/protocol.ts'

export const HISTORY_VERSION = 2
export const MAIN_BRANCH_ID = 'main'

export type HistoryCategory =
  | 'text'
  | 'image'
  | 'vector'
  | 'object'
  | 'page'
  | 'comment'
  | 'redaction'
  | 'bookmark'
  | 'link'
  | 'form'
  | 'signature'
  | 'theme'
  | 'protection'

export interface BlobRef {
  __blob: string
}

export interface SerializedFontReplacement {
  key: string
  blob: string
}

export interface HistoryBranch {
  id: string
  name: string
  colorIndex: number
  tipId: string | null
}

export interface MoveSectionMeta {
  movedPageIds: string[]
  fromSectionByPage: Record<string, string>
  toSectionId: string
  beforePageId: string | null
  targetOrder: string[]
  sourceOrders: Record<string, string[]>
  /** Single-page PDF blob SHA-256 hash per cross-section moved page, captured right before the move. */
  pagePdfBlobs?: Record<string, string>
  /** Section page lists immediately before and after the move for in-session undo/redo/checkout restoration. */
  sectionsBefore?: Array<{ id: string; pageIds: string[] }>
  sectionsAfter?: Array<{ id: string; pageIds: string[] }>
}

export interface HistoryNode {
  id: string
  parentId: string | null
  branchId: string
  label: string
  category: HistoryCategory
  timestamp: number
  enabled: boolean
  pageIds: string[]
  sectionIds?: string[]
  moveMeta?: MoveSectionMeta
  prelude: unknown[]
  command: unknown
  blobHashes: string[]
  nonReplayable?: boolean
}

export interface StoredHistory {
  version: typeof HISTORY_VERSION
  headId: string | null
  branches: Record<string, HistoryBranch>
  nodes: Record<string, HistoryNode>
  fonts: SerializedFontReplacement[]
  nextBranchNumber: number
}

/** Legacy v1 linear history shape, migrated automatically by normalizeHistory(). */
interface LegacyHistoryEntry {
  id: string
  label: string
  category: HistoryCategory
  timestamp: number
  enabled: boolean
  pageIds: string[]
  prelude: unknown[]
  command: unknown
  blobHashes: string[]
  nonReplayable?: boolean
}

export interface CommandDescriptor {
  label: string
  category: HistoryCategory
  pageIds: string[]
  nonReplayable?: boolean
}

export type DownloadableAsset =
  | { kind: 'blob'; hash: string; baseName: string; fallbackExt?: string }
  | { kind: 'svg'; content: string; filename: string }
  | { kind: 'rgba'; width: number; height: number; hash: string; filename: string }

export function emptyHistory(): StoredHistory {
  return {
    version: HISTORY_VERSION,
    headId: null,
    branches: {
      [MAIN_BRANCH_ID]: { id: MAIN_BRANCH_ID, name: 'Main', colorIndex: 0, tipId: null },
    },
    nodes: {},
    fonts: [],
    nextBranchNumber: 2,
  }
}

export function normalizeHistory(raw: unknown): StoredHistory {
  if (!raw || typeof raw !== 'object') return emptyHistory()
  const candidate = raw as Record<string, unknown>

  if (candidate.version === HISTORY_VERSION && candidate.nodes && typeof candidate.nodes === 'object' && candidate.branches && typeof candidate.branches === 'object') {
    const branches = cloneValue(candidate.branches as Record<string, HistoryBranch>)
    const nodes = cloneValue(candidate.nodes as Record<string, HistoryNode>)
    if (Object.keys(branches).length === 0) {
      branches[MAIN_BRANCH_ID] = { id: MAIN_BRANCH_ID, name: 'Main', colorIndex: 0, tipId: null }
    }
    const rawHeadId = typeof candidate.headId === 'string' ? candidate.headId : null
    const headId = rawHeadId && nodes[rawHeadId] ? rawHeadId : null
    const nextBranchNumber =
      typeof candidate.nextBranchNumber === 'number' && candidate.nextBranchNumber >= 2 ? candidate.nextBranchNumber : Object.keys(branches).length + 1
    return {
      version: HISTORY_VERSION,
      headId,
      branches,
      nodes,
      fonts: Array.isArray(candidate.fonts) ? cloneValue(candidate.fonts as SerializedFontReplacement[]) : [],
      nextBranchNumber,
    }
  }

  // Migrate legacy v1 linear history into a single "Main" branch.
  if (Array.isArray(candidate.entries)) {
    const entries = candidate.entries as LegacyHistoryEntry[]
    const migrated = emptyHistory()
    migrated.fonts = Array.isArray(candidate.fonts) ? cloneValue(candidate.fonts as SerializedFontReplacement[]) : []
    let parentId: string | null = null
    for (const entry of entries) {
      const node: HistoryNode = {
        id: entry.id,
        parentId,
        branchId: MAIN_BRANCH_ID,
        label: entry.label,
        category: entry.category,
        timestamp: entry.timestamp,
        enabled: entry.enabled,
        pageIds: cloneValue(entry.pageIds ?? []),
        prelude: cloneValue(entry.prelude ?? []),
        command: cloneValue(entry.command),
        blobHashes: cloneValue(entry.blobHashes ?? []),
        ...(entry.nonReplayable ? { nonReplayable: true } : {}),
      }
      migrated.nodes[node.id] = node
      parentId = node.id
    }
    migrated.branches[MAIN_BRANCH_ID].tipId = parentId
    const rawActiveIndex = typeof candidate.activeIndex === 'number' ? candidate.activeIndex : entries.length - 1
    const activeIndex = Math.min(rawActiveIndex, entries.length - 1)
    migrated.headId = activeIndex >= 0 ? (entries[activeIndex]?.id ?? null) : null
    return migrated
  }

  return emptyHistory()
}

export function isBlobRef(value: unknown): value is BlobRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return keys.length === 1 && keys[0] === '__blob' && typeof (value as BlobRef).__blob === 'string'
}

export function cloneValue<T>(value: T): T {
  if (value instanceof Uint8Array) return value.slice() as T
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as T
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) out[key] = cloneValue(entry)
    }
    return out as T
  }
  return value
}

export async function hashBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function extractBlobs(value: unknown, blobs: Map<string, Uint8Array> = new Map()): Promise<{ serialized: unknown; blobs: Map<string, Uint8Array> }> {
  if (value instanceof Uint8Array) {
    const copy = value.slice()
    const hash = await hashBytes(copy)
    if (!blobs.has(hash)) blobs.set(hash, copy)
    return { serialized: { __blob: hash } satisfies BlobRef, blobs }
  }
  if (Array.isArray(value)) {
    const items: unknown[] = []
    for (const item of value) {
      items.push((await extractBlobs(item, blobs)).serialized)
    }
    return { serialized: items, blobs }
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry !== undefined) out[key] = (await extractBlobs(entry, blobs)).serialized
    }
    return { serialized: out, blobs }
  }
  return { serialized: value, blobs }
}

export function rehydrateBlobs<T = unknown>(value: unknown, blobs: ReadonlyMap<string, Uint8Array>): T {
  if (isBlobRef(value)) {
    const found = blobs.get(value.__blob)
    if (!found) throw new Error(`Missing stored asset (${value.__blob.slice(0, 8)})`)
    return found.slice() as T
  }
  if (Array.isArray(value)) return value.map((item) => rehydrateBlobs(item, blobs)) as T
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      out[key] = rehydrateBlobs(entry, blobs)
    }
    return out as T
  }
  return value as T
}

export function sanitizeCommandForHistory(command: Command): Command {
  if (command.kind === 'protect') {
    return {
      kind: 'protect',
      userPassword: '',
      ownerPassword: '',
      permissions: cloneValue(command.permissions),
      entropy: new Uint8Array(0),
    }
  }
  if (command.kind === 'insertDocument') {
    return {
      kind: 'insertDocument',
      bytes: command.bytes.slice(),
      password: '',
      before: command.before,
    }
  }
  if (command.kind === 'insertDocumentDetailed') {
    return {
      kind: 'insertDocumentDetailed',
      bytes: command.bytes.slice(),
      password: '',
      before: command.before,
      sectionTitle: command.sectionTitle,
    }
  }
  return cloneValue(command)
}

function unique(ids: Iterable<string>): string[] {
  return [...new Set(ids)]
}

function targetPages(targets: ReadonlyArray<{ pageId: string }>): string[] {
  return unique(targets.map((target) => target.pageId))
}

function markupLabel(markup: MarkupRequest): { label: string; category: HistoryCategory } {
  switch (markup.kind) {
    case 'highlight':
      return { label: 'Add highlight', category: 'comment' }
    case 'note':
      return { label: 'Add note', category: 'comment' }
    case 'ink':
      return { label: 'Add drawing', category: 'comment' }
    case 'rectangle':
      return { label: 'Add rectangle', category: 'comment' }
    case 'ellipse':
      return { label: 'Add ellipse', category: 'comment' }
    case 'arrow':
      return { label: 'Add arrow', category: 'comment' }
    case 'stamp':
      return { label: `Add stamp (${markup.label})`, category: 'comment' }
    case 'textBox':
      return { label: 'Add text box', category: 'comment' }
    case 'redactArea':
      return { label: 'Mark area for redaction', category: 'redaction' }
    case 'redactText':
      return { label: 'Mark text for redaction', category: 'redaction' }
  }
}

export function classifyCommand(command: Command, prelude: readonly Command[] = []): CommandDescriptor | null {
  switch (command.kind) {
    // Text
    case 'commitEdit': {
      const preview = prelude.at(-1)
      const isNew = preview?.kind === 'previewNewText'
      const pageId = preview && (preview.kind === 'previewEdit' || preview.kind === 'previewNewText') ? [preview.pageId] : []
      return { label: isNew ? 'Add text' : 'Edit text', category: 'text', pageIds: pageId }
    }
    case 'deleteTextMatches':
      return { label: 'Delete matching text', category: 'text', pageIds: targetPages(command.targets) }
    case 'editTextMatches':
      return { label: 'Edit matching text', category: 'text', pageIds: targetPages(command.request.targets) }

    // Images
    case 'insertImage':
      return { label: 'Insert image', category: 'image', pageIds: [command.pageId] }
    case 'moveImage':
      return { label: 'Move image', category: 'image', pageIds: [command.pageId] }
    case 'replaceImage':
      return { label: 'Replace image', category: 'image', pageIds: [command.pageId] }
    case 'deleteImage':
      return { label: 'Delete image', category: 'image', pageIds: [command.pageId] }
    case 'deleteMatchingImages':
      return { label: 'Delete matching images', category: 'image', pageIds: [command.pageId] }
    case 'deleteImagesMany':
      return { label: 'Delete selected images', category: 'image', pageIds: targetPages(command.targets) }
    case 'moveImagesMany':
      return { label: 'Move selected images', category: 'image', pageIds: targetPages(command.targets) }
    case 'replaceImagesMany':
      return { label: 'Replace selected images', category: 'image', pageIds: targetPages(command.targets) }

    // Mixed objects
    case 'deleteObjects':
      return {
        label: 'Delete selected objects',
        category: 'object',
        pageIds: unique([
          ...command.selection.images.map((item) => item.pageId),
          ...command.selection.text.map((item) => item.pageId),
          ...command.selection.vectors.map((item) => item.pageId),
        ]),
      }
    case 'moveObjects':
      return {
        label: 'Move selected objects',
        category: 'object',
        pageIds: unique([
          ...command.selection.images.map((item) => item.pageId),
          ...command.selection.text.map((item) => item.pageId),
          ...command.selection.vectors.map((item) => item.pageId),
        ]),
      }

    // Vectors
    case 'transformVectors':
      return { label: 'Transform shapes', category: 'vector', pageIds: [command.pageId] }
    case 'transformVectorsMany':
      return { label: 'Transform shapes', category: 'vector', pageIds: targetPages(command.targets) }
    case 'restyleVectors':
      return { label: 'Restyle shapes', category: 'vector', pageIds: [command.pageId] }
    case 'restyleVectorsMany':
      return { label: 'Restyle shapes', category: 'vector', pageIds: targetPages(command.targets) }
    case 'reshapeVector':
      return { label: 'Reshape shape', category: 'vector', pageIds: [command.pageId] }
    case 'reorderVectors':
      return { label: 'Reorder shapes', category: 'vector', pageIds: [command.pageId] }
    case 'deleteVectors':
      return { label: 'Delete shapes', category: 'vector', pageIds: targetPages(command.targets) }
    case 'insertSvg':
      return { label: 'Insert SVG', category: 'vector', pageIds: [command.pageId] }
    case 'replaceVectorsWithSvg':
      return { label: 'Replace with SVG', category: 'vector', pageIds: [command.pageId] }

    // Bookmarks
    case 'addBookmark':
      return { label: command.title ? `Add bookmark (${command.title})` : 'Add bookmark', category: 'bookmark', pageIds: [] }
    case 'renameBookmark':
      return { label: command.title ? `Rename bookmark (${command.title})` : 'Rename bookmark', category: 'bookmark', pageIds: [] }
    case 'retargetBookmark':
      return { label: 'Retarget bookmark', category: 'bookmark', pageIds: [] }
    case 'moveBookmark':
      return { label: 'Move bookmark', category: 'bookmark', pageIds: [] }
    case 'deleteBookmark':
      return { label: 'Delete bookmark', category: 'bookmark', pageIds: [] }

    // Links
    case 'addLink':
      return { label: 'Add link', category: 'link', pageIds: [command.pageId] }
    case 'updateLink':
      return { label: 'Update link', category: 'link', pageIds: [command.pageId] }

    // Pages
    case 'rotatePages':
      return { label: command.pageIds.length > 1 ? `Rotate ${command.pageIds.length} pages` : 'Rotate page', category: 'page', pageIds: unique(command.pageIds) }
    case 'deletePages':
      return { label: command.pageIds.length > 1 ? `Delete ${command.pageIds.length} pages` : 'Delete page', category: 'page', pageIds: unique(command.pageIds) }
    case 'movePages':
      return { label: command.pageIds.length > 1 ? `Move ${command.pageIds.length} pages` : 'Move page', category: 'page', pageIds: unique(command.pageIds) }
    case 'insertBlankPage':
      return { label: 'Insert blank page', category: 'page', pageIds: [] }
    case 'insertDocument':
      return {
        label: 'Insert pages from PDF',
        category: 'page',
        pageIds: [],
        ...(command.password ? { nonReplayable: true } : {}),
      }
    case 'insertDocumentDetailed':
      return {
        label: command.sectionTitle ? `Add PDF (${command.sectionTitle})` : 'Add PDF',
        category: 'page',
        pageIds: [],
        ...(command.password ? { nonReplayable: true } : {}),
      }

    // Comments & redactions
    case 'addMarkup': {
      const { label, category } = markupLabel(command.markup)
      return { label, category, pageIds: [command.pageId] }
    }
    case 'deleteComment':
      return { label: 'Delete comment', category: 'comment', pageIds: [command.pageId] }
    case 'setCommentContents':
      return { label: 'Edit comment', category: 'comment', pageIds: [] }
    case 'applyRedactions':
      return { label: 'Apply redactions', category: 'redaction', pageIds: [] }

    // Forms
    case 'setField':
      return { label: 'Fill in field', category: 'form', pageIds: [] }
    case 'addField':
      return { label: command.field.name ? `Add field (${command.field.name})` : 'Add field', category: 'form', pageIds: [command.pageId] }
    case 'setFieldProperties':
      return { label: 'Change field properties', category: 'form', pageIds: [] }
    case 'moveWidget':
      return { label: 'Move field', category: 'form', pageIds: [command.pageId] }
    case 'deleteField':
      return { label: 'Delete field', category: 'form', pageIds: [] }

    // Visual signatures
    case 'addSignature':
      return { label: command.name ? `Add signature (${command.name})` : 'Add signature', category: 'signature', pageIds: [command.pageId] }

    // Themes
    case 'applyTheme':
      return { label: 'Apply theme', category: 'theme', pageIds: command.request.pageIds ? unique(command.request.pageIds) : [] }
    case 'setPageThemeRole':
      return { label: `Change page theme (${command.request.role})`, category: 'theme', pageIds: [command.request.pageId] }
    case 'setCustomBackground':
      return {
        label: command.name ? `Set background (${command.name})` : 'Set custom background',
        category: 'theme',
        pageIds: command.pageIds ? unique(command.pageIds) : [],
      }
    case 'removeTheme':
      return { label: 'Remove theme', category: 'theme', pageIds: command.pageIds ? unique(command.pageIds) : [] }
    case 'insertBlankPageWithTheme':
      return { label: 'Insert blank page', category: 'theme', pageIds: [] }
    case 'insertThemedPage':
      return { label: `Insert themed page (${command.role})`, category: 'theme', pageIds: [] }

    // Protection
    case 'protect':
      return { label: 'Protect document', category: 'protection', pageIds: [], nonReplayable: true }
    case 'unprotect':
      return { label: 'Remove protection', category: 'protection', pageIds: [] }

    // Non-recordable commands
    case 'open':
    case 'unlock':
    case 'pages':
    case 'renderTile':
    case 'save':
    case 'saveWithPieceInfo':
    case 'saveWithoutPieceInfo':
    case 'hasSignedFields':
    case 'visibleFingerprint':
    case 'readPieceInfoMeta':
    case 'readPieceInfoHistory':
    case 'readPieceInfoOriginal':
    case 'readPieceInfoBlob':
    case 'readPieceInfoSections':
    case 'readPieceInfoSectionOriginal':
    case 'extractMergedWithSections':
    case 'inspectPdfBytes':
    case 'attachPieceInfoToPdf':
    case 'buildSectionExport':
    case 'hitText':
    case 'hitDraft':
    case 'textBlocks':
    case 'selectText':
    case 'find':
    case 'paragraphText':
    case 'previewEdit':
    case 'previewNewText':
    case 'pageFonts':
    case 'registerFontReplacement':
    case 'images':
    case 'setFocusedImage':
    case 'matchingImages':
    case 'matchingImagesWithOptions':
    case 'matchingObjectGroups':
    case 'vectors':
    case 'matchingVectors':
    case 'matchingVectorGroups':
    case 'exportVectorsSvg':
    case 'outline':
    case 'protection':
    case 'grantOwnerRights':
    case 'links':
    case 'cancelEdit':
    case 'matchingText':
    case 'paragraphInfo':
    case 'textParagraphs':
    case 'previewBulkText':
    case 'clearBulkPreview':
    case 'extractPages':
    case 'comments':
    case 'fields':
    case 'inspectCertificate':
    case 'signField':
    case 'signatures':
    case 'themeCatalog':
    case 'documentTheme':
    case 'undo':
    case 'redo':
      return null
  }
}

export function isHistoryCandidate(command: Command): boolean {
  return (
    command.kind === 'previewEdit' ||
    command.kind === 'previewNewText' ||
    command.kind === 'cancelEdit' ||
    command.kind === 'registerFontReplacement' ||
    command.kind === 'undo' ||
    command.kind === 'redo' ||
    classifyCommand(command) !== null
  )
}

export function dirtyPagesOfResult(result: unknown): string[] {
  if (typeof result !== 'object' || result === null) return []
  if ('dirtyPages' in result && Array.isArray((result as { dirtyPages: unknown }).dirtyPages)) {
    return (result as { dirtyPages: unknown[] }).dirtyPages.filter((item): item is string => typeof item === 'string')
  }
  if (
    'pagesChange' in result &&
    typeof (result as { pagesChange: unknown }).pagesChange === 'object' &&
    (result as { pagesChange: { dirtyPages?: unknown } }).pagesChange !== null
  ) {
    const pagesChange = (result as { pagesChange: { dirtyPages?: unknown } }).pagesChange
    if (Array.isArray(pagesChange.dirtyPages)) {
      return pagesChange.dirtyPages.filter((item): item is string => typeof item === 'string')
    }
  }
  return []
}

// ---------------------------------------------------------------------------
// Git-style branching tree operations
// ---------------------------------------------------------------------------

export function pathToNode(nodes: Readonly<Record<string, HistoryNode>>, targetId: string | null): HistoryNode[] {
  const path: HistoryNode[] = []
  const seen = new Set<string>()
  let cursor = targetId
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const node = nodes[cursor]
    if (!node) break
    path.push(node)
    cursor = node.parentId
  }
  path.reverse()
  return path
}

export function pathIdsToNode(nodes: Readonly<Record<string, HistoryNode>>, targetId: string | null): Set<string> {
  return new Set(pathToNode(nodes, targetId).map((node) => node.id))
}

export function childrenOf(nodes: Readonly<Record<string, HistoryNode>>, parentId: string | null): HistoryNode[] {
  return Object.values(nodes)
    .filter((node) => node.parentId === parentId)
    .sort((left, right) => left.timestamp - right.timestamp || left.id.localeCompare(right.id))
}

export function hasChildren(nodes: Readonly<Record<string, HistoryNode>>, nodeId: string): boolean {
  return Object.values(nodes).some((node) => node.parentId === nodeId)
}

export function collectSubtreeIds(nodes: Readonly<Record<string, HistoryNode>>, rootId: string): Set<string> {
  const removed = new Set<string>()
  const queue = [rootId]
  while (queue.length > 0) {
    const current = queue.pop()!
    if (removed.has(current) || !nodes[current]) continue
    removed.add(current)
    for (const node of Object.values(nodes)) {
      if (node.parentId === current) queue.push(node.id)
    }
  }
  return removed
}

export function previousEnabledOnPath(nodes: Readonly<Record<string, HistoryNode>>, headId: string | null): string | null {
  let cursor = headId
  const seen = new Set<string>()
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const node = nodes[cursor]
    if (!node) return null
    if (node.enabled) return node.parentId
    cursor = node.parentId
  }
  return null
}

export function canReplayUndo(nodes: Readonly<Record<string, HistoryNode>>, headId: string | null): boolean {
  return pathToNode(nodes, headId).some((node) => node.enabled)
}

export function nextEnabledChild(nodes: Readonly<Record<string, HistoryNode>>, headId: string | null, preferredBranchId?: string | null): string | null {
  const children = childrenOf(nodes, headId)
  if (children.length === 0) return null
  const ordered = preferredBranchId
    ? [...children.filter((node) => node.branchId === preferredBranchId), ...children.filter((node) => node.branchId !== preferredBranchId)]
    : children
  for (const child of ordered) {
    if (child.enabled) return child.id
    const nested = nextEnabledChild(nodes, child.id, preferredBranchId)
    if (nested) return nested
  }
  return null
}

export function allReferencedBlobHashes(history: Pick<StoredHistory, 'nodes' | 'fonts'>): string[] {
  const hashes = new Set<string>()
  for (const font of history.fonts) hashes.add(font.blob)
  for (const node of Object.values(history.nodes)) {
    for (const hash of node.blobHashes) hashes.add(hash)
  }
  return [...hashes].sort()
}

export function appendNode(
  history: StoredHistory,
  draft: Omit<HistoryNode, 'parentId' | 'branchId'>,
): { history: StoredHistory; node: HistoryNode; forked: boolean } {
  const nextBranches = cloneValue(history.branches)
  const nextNodes = cloneValue(history.nodes)
  const parentId = history.headId
  let nextBranchNumber = history.nextBranchNumber

  // Stay on the current branch if head is a branch tip (or baseline with no children yet).
  let branch = Object.values(nextBranches).find((item) => item.tipId === parentId)
  let forked = false

  if (branch && parentId === null && childrenOf(nextNodes, null).length > 0) {
    // Baseline already has a branch starting from it — fork a new branch!
    branch = undefined
  }

  if (!branch) {
    // Head is not a tip (editing from an earlier point) -> create a new branch.
    forked = true
    const id = `branch-${nextBranchNumber}`
    const colorIndex = nextBranchNumber - 1
    branch = {
      id,
      name: `Branch ${nextBranchNumber}`,
      colorIndex,
      tipId: draft.id,
    }
    nextBranches[id] = branch
    nextBranchNumber += 1
  } else {
    branch.tipId = draft.id
  }

  const node: HistoryNode = {
    ...draft,
    parentId,
    branchId: branch.id,
  }
  nextNodes[node.id] = node

  return {
    history: {
      ...history,
      headId: node.id,
      branches: nextBranches,
      nodes: nextNodes,
      nextBranchNumber,
    },
    node,
    forked,
  }
}

function reconcileBranches(branches: Record<string, HistoryBranch>, nodes: Record<string, HistoryNode>): Record<string, HistoryBranch> {
  const out: Record<string, HistoryBranch> = {}
  for (const [id, branch] of Object.entries(branches)) {
    const owned = Object.values(nodes).filter((node) => node.branchId === id)
    if (owned.length === 0) {
      if (id === MAIN_BRANCH_ID && Object.keys(nodes).length === 0) {
        out[id] = { ...branch, tipId: null }
      }
      continue
    }
    let tipId = branch.tipId && nodes[branch.tipId] ? branch.tipId : null
    if (!tipId || nodes[tipId].branchId !== id) {
      // Pick the latest leaf owned by this branch.
      const leaves = owned.filter((candidate) => !owned.some((other) => other.parentId === candidate.id))
      leaves.sort((left, right) => right.timestamp - left.timestamp || right.id.localeCompare(left.id))
      tipId = (leaves[0] ?? owned[owned.length - 1]).id
    }
    out[id] = { ...branch, tipId }
  }
  if (Object.keys(out).length === 0) {
    out[MAIN_BRANCH_ID] = { id: MAIN_BRANCH_ID, name: 'Main', colorIndex: 0, tipId: null }
  }
  return out
}

export function spliceDeleteNode(history: StoredHistory, nodeId: string): { history: StoredHistory; nextHeadId: string | null } {
  const target = history.nodes[nodeId]
  if (!target) return { history, nextHeadId: history.headId }

  const nextNodes = cloneValue(history.nodes)
  delete nextNodes[nodeId]
  for (const node of Object.values(nextNodes)) {
    if (node.parentId === nodeId) {
      node.parentId = target.parentId
    }
  }

  const nextBranches = cloneValue(history.branches)
  const ownerBranch = nextBranches[target.branchId]
  if (ownerBranch && ownerBranch.tipId === nodeId) {
    ownerBranch.tipId = target.parentId
  }

  const reconciled = reconcileBranches(nextBranches, nextNodes)
  const nextHeadId = history.headId === nodeId ? target.parentId : history.headId
  return {
    history: {
      ...history,
      headId: nextHeadId && nextNodes[nextHeadId] ? nextHeadId : null,
      branches: reconciled,
      nodes: nextNodes,
    },
    nextHeadId: nextHeadId && nextNodes[nextHeadId] ? nextHeadId : null,
  }
}

export function deleteSubtree(history: StoredHistory, rootId: string): { history: StoredHistory; nextHeadId: string | null } {
  const root = history.nodes[rootId]
  if (!root) return { history, nextHeadId: history.headId }

  const removed = collectSubtreeIds(history.nodes, rootId)
  const nextNodes = cloneValue(history.nodes)
  for (const id of removed) delete nextNodes[id]

  const nextBranches = reconcileBranches(cloneValue(history.branches), nextNodes)
  const nextHeadId = history.headId && removed.has(history.headId) ? root.parentId : history.headId
  const safeHeadId = nextHeadId && nextNodes[nextHeadId] ? nextHeadId : null
  return {
    history: {
      ...history,
      headId: safeHeadId,
      branches: nextBranches,
      nodes: nextNodes,
    },
    nextHeadId: safeHeadId,
  }
}

export function detectAssetFormat(bytes: Uint8Array): { ext: string; mime: string } {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { ext: 'png', mime: 'image/png' }
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' }
  }
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return { ext: 'webp', mime: 'image/webp' }
  }
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11])
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1' || brand === 'msf1') {
      return { ext: 'avif', mime: 'image/avif' }
    }
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return { ext: 'gif', mime: 'image/gif' }
  }
  if (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    return { ext: 'pdf', mime: 'application/pdf' }
  }
  return { ext: 'bin', mime: 'application/octet-stream' }
}

export function downloadableAssetOf(node: HistoryNode): DownloadableAsset | null {
  const command = node.command as Partial<Command> & Record<string, unknown>
  if (!command || typeof command !== 'object') return null

  if (command.kind === 'insertImage' || command.kind === 'replaceImage' || command.kind === 'replaceImagesMany') {
    const rawBytes = command.bytes
    if (isBlobRef(rawBytes)) {
      return { kind: 'blob', hash: rawBytes.__blob, baseName: `${command.kind}-${node.id.slice(0, 6)}` }
    }
  }
  if (command.kind === 'setCustomBackground') {
    const rawBytes = command.bytes
    if (isBlobRef(rawBytes)) {
      const name = typeof command.name === 'string' && command.name.trim() ? command.name.trim().replace(/\.[^.]+$/, '') : `background-${node.id.slice(0, 6)}`
      return { kind: 'blob', hash: rawBytes.__blob, baseName: name }
    }
  }
  if (command.kind === 'insertSvg' || command.kind === 'replaceVectorsWithSvg') {
    if (typeof command.svg === 'string' && command.svg.length > 0) {
      return { kind: 'svg', content: command.svg, filename: `vector-${node.id.slice(0, 6)}.svg` }
    }
  }
  if (command.kind === 'addSignature') {
    const mark = command.mark as { kind?: string; width?: number; height?: number; rgba?: unknown } | undefined
    if (mark?.kind === 'image' && typeof mark.width === 'number' && typeof mark.height === 'number' && isBlobRef(mark.rgba)) {
      return { kind: 'rgba', width: mark.width, height: mark.height, hash: mark.rgba.__blob, filename: `signature-${node.id.slice(0, 6)}.png` }
    }
  }
  return null
}
