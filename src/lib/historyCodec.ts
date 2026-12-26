import type { Command, MarkupRequest } from '@/types/protocol.ts'

export const HISTORY_VERSION = 1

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

export interface HistoryEntry {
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

export interface StoredHistory {
  version: number
  activeIndex: number
  entries: HistoryEntry[]
  fonts: SerializedFontReplacement[]
}

export interface CommandDescriptor {
  label: string
  category: HistoryCategory
  pageIds: string[]
  nonReplayable?: boolean
}

export function emptyHistory(): StoredHistory {
  return { version: HISTORY_VERSION, activeIndex: -1, entries: [], fonts: [] }
}

function isBlobRef(value: unknown): value is BlobRef {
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
      return { label: 'Insert pages from PDF', category: 'page', pageIds: [] }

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

export function previousEnabledIndex(entries: readonly HistoryEntry[], activeIndex: number): number {
  for (let index = activeIndex - 1; index >= 0; index--) {
    if (entries[index].enabled) return index
  }
  return -1
}

export function nextEnabledIndex(entries: readonly HistoryEntry[], activeIndex: number): number | null {
  for (let index = activeIndex + 1; index < entries.length; index++) {
    if (entries[index].enabled) return index
  }
  return null
}

export function canReplayStepBack(entries: readonly HistoryEntry[], activeIndex: number): boolean {
  for (let index = Math.min(activeIndex, entries.length - 1); index >= 0; index--) {
    if (entries[index].enabled) return true
  }
  return false
}
