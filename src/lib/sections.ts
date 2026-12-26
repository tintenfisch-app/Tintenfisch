import { zipSync } from 'fflate'
import { cloneValue, type StoredHistory } from '@/lib/historyCodec.ts'
import type { Command, PageSummary } from '@/types/protocol.ts'

export interface PdfSection {
  id: string
  name: string
  originalName: string
  collapsed: boolean
  pageIds: string[]
  /** Full branching history imported from this PDF (or updated when section history is reset/edited). */
  priorHistory: StoredHistory | null
  /** Maps source PageId (inside original PDF / priorHistory) -> live session PageId. */
  sessionPageMap: Record<string, string>
  /** True when the imported source PDF contained signed signature fields. */
  hasSignedFields: boolean
  /** True when this section's history was explicitly cleared (e.g. after redaction). */
  baselineReset?: boolean
  /** Node IDs already present inside `priorHistory` (used to avoid duplicating the first PDF's pre-session steps). */
  priorNodeIds?: string[]
  /** Initial session pageIds when this section entered the multi-PDF session. */
  initialSessionPageIds?: string[]
}

export interface SerializedSectionsPayload {
  version: 1
  sections: PdfSection[]
}

export function stripPdfExtension(name: string): string {
  return name.replace(/\.pdf$/i, '')
}

export function ensurePdfExtension(name: string): string {
  const trimmed = name.trim() || 'document'
  return /\.pdf$/i.test(trimmed) ? trimmed : `${trimmed}.pdf`
}

/** Auto-disambiguate duplicate filenames: report.pdf -> report (2).pdf -> report (3).pdf */
export function disambiguateFilename(name: string, existingNames: Iterable<string>): string {
  const normalized = ensurePdfExtension(name)
  const taken = new Set<string>()
  for (const existing of existingNames) taken.add(existing.toLowerCase())
  if (!taken.has(normalized.toLowerCase())) return normalized
  const base = stripPdfExtension(normalized)
  let index = 2
  while (taken.has(`${base} (${index}).pdf`.toLowerCase())) {
    index += 1
  }
  return `${base} (${index}).pdf`
}

export function exportFilename(sectionName: string, suffix: string, existingNames: Iterable<string>): string {
  const base = stripPdfExtension(sectionName)
  const cleanSuffix = suffix.trim()
  const raw = `${base}${cleanSuffix}.pdf`
  return disambiguateFilename(raw, existingNames)
}

export function createSection(params: {
  id?: string
  name: string
  originalName?: string
  pageIds: string[]
  priorHistory?: StoredHistory | null
  sessionPageMap?: Record<string, string>
  hasSignedFields?: boolean
  priorNodeIds?: string[]
  initialSessionPageIds?: string[]
}): PdfSection {
  const pageIds = [...params.pageIds]
  const sessionPageMap = params.sessionPageMap
    ? { ...params.sessionPageMap }
    : Object.fromEntries(pageIds.map((id) => [id, id]))
  return {
    id: params.id ?? crypto.randomUUID(),
    name: params.name,
    originalName: params.originalName ?? params.name,
    collapsed: false,
    pageIds,
    priorHistory: params.priorHistory ? cloneValue(params.priorHistory) : null,
    sessionPageMap,
    hasSignedFields: params.hasSignedFields ?? false,
    ...(params.priorNodeIds ? { priorNodeIds: [...params.priorNodeIds] } : {}),
    ...(params.initialSessionPageIds ? { initialSessionPageIds: [...params.initialSessionPageIds] } : { initialSessionPageIds: [...pageIds] }),
  }
}

export function sectionOfPage(sections: readonly PdfSection[], pageId: string | null | undefined): PdfSection | null {
  if (!pageId) return null
  return sections.find((section) => section.pageIds.includes(pageId)) ?? null
}

export function perSectionPageInfo(
  sections: readonly PdfSection[],
  pageId: string | null | undefined,
): { section: PdfSection; pageNumber: number; pageCount: number } | null {
  const section = sectionOfPage(sections, pageId)
  if (!section || !pageId) return null
  const idx = section.pageIds.indexOf(pageId)
  if (idx < 0) return null
  return { section, pageNumber: idx + 1, pageCount: section.pageIds.length }
}

/**
 * Reconcile section page lists against the authoritative ordered `pages` array from the engine.
 * - Removed pages are stripped from their sections.
 * - Any section that ends up with 0 pages is auto-removed.
 * - Newly inserted pages (not present in any existing section) inherit the section of their
 *   preceding neighbor (or the first section if inserted at index 0).
 * - Sections are kept contiguous in `pages` order; if pages from two sections interleave
 *   without an explicit `movePagesAcrossSections`, each page keeps its previous owner unless
 *   a section split is impossible, in which case ordering follows first appearance.
 */
export function syncSectionsWithPages(sections: readonly PdfSection[], pages: readonly PageSummary[]): PdfSection[] {
  const liveIds = pages.map((p) => p.id)
  if (liveIds.length === 0) return []
  if (sections.length === 0) return []

  const owner = new Map<string, string>()
  for (const section of sections) {
    for (const id of section.pageIds) owner.set(id, section.id)
  }

  // Assign any brand-new pageIds to their neighbor's section.
  for (let i = 0; i < liveIds.length; i++) {
    const id = liveIds[i]
    if (owner.has(id)) continue
    let assigned: string | undefined
    for (let j = i - 1; j >= 0; j--) {
      if (owner.has(liveIds[j])) {
        assigned = owner.get(liveIds[j])
        break
      }
    }
    if (!assigned) {
      for (let j = i + 1; j < liveIds.length; j++) {
        if (owner.has(liveIds[j])) {
          assigned = owner.get(liveIds[j])
          break
        }
      }
    }
    assigned ??= sections[0].id
    owner.set(id, assigned)
  }

  // Rebuild contiguous page lists preserving section order by first appearance, falling back to original order.
  const sectionMap = new Map(sections.map((s) => [s.id, { ...s, pageIds: [] as string[] }]))
  for (const id of liveIds) {
    const sid = owner.get(id)
    const sec = sid ? sectionMap.get(sid) : undefined
    if (sec) sec.pageIds.push(id)
  }

  const ordered: PdfSection[] = []
  const seen = new Set<string>()
  for (const id of liveIds) {
    const sid = owner.get(id)
    if (!sid || seen.has(sid)) continue
    const sec = sectionMap.get(sid)
    if (sec && sec.pageIds.length > 0) {
      seen.add(sid)
      ordered.push(sec)
    }
  }
  return ordered
}

/**
 * Reassign moved pages to `targetSectionId` at position `beforePageId` (or end of target section).
 * Any source section that becomes empty is auto-removed.
 */
export function movePagesToSection(
  sections: readonly PdfSection[],
  movedPageIds: readonly string[],
  targetSectionId: string,
  beforePageId: string | null,
): PdfSection[] {
  const moving = new Set(movedPageIds)
  if (moving.size === 0) return [...sections]

  const result: PdfSection[] = []
  for (const section of sections) {
    const remaining = section.pageIds.filter((id) => !moving.has(id))
    if (section.id === targetSectionId) {
      const insertAt = beforePageId ? remaining.indexOf(beforePageId) : -1
      const at = insertAt >= 0 ? insertAt : remaining.length
      const orderedMoved = sections.flatMap((s) => s.pageIds).filter((id) => moving.has(id))
      remaining.splice(at, 0, ...orderedMoved)
    }
    if (remaining.length > 0) {
      result.push({ ...section, pageIds: remaining })
    }
  }
  return result
}

export function reorderSection(
  sections: readonly PdfSection[],
  sectionId: string,
  direction: 'up' | 'down',
): { nextSections: PdfSection[]; pageIds: string[]; before: string | null } | null {
  const index = sections.findIndex((s) => s.id === sectionId)
  if (index < 0) return null
  const targetIndex = direction === 'up' ? index - 1 : index + 1
  if (targetIndex < 0 || targetIndex >= sections.length) return null

  const nextSections = [...sections]
  const [moved] = nextSections.splice(index, 1)
  nextSections.splice(targetIndex, 0, moved)

  const afterSection = nextSections[targetIndex + 1]
  const before = afterSection?.pageIds[0] ?? null
  return { nextSections, pageIds: [...moved.pageIds], before }
}

/** Compute inverse mapping: live session PageId -> source PDF PageId. */
export function invertPageMap(sessionPageMap: Readonly<Record<string, string>>): Map<string, string> {
  const inv = new Map<string, string>()
  for (const [src, dst] of Object.entries(sessionPageMap)) {
    inv.set(dst, src)
  }
  return inv
}

/** Return the set of section IDs affected by a command given the current sections. */
export function sectionIdsForPageIds(sections: readonly PdfSection[], pageIds: readonly string[]): string[] {
  if (sections.length === 0) return []
  if (pageIds.length === 0) return sections.map((s) => s.id)
  const touched = new Set<string>()
  for (const pageId of pageIds) {
    const sec = sectionOfPage(sections, pageId)
    if (sec) touched.add(sec.id)
  }
  return sections.filter((s) => touched.has(s.id)).map((s) => s.id)
}

/**
 * Split a multi-page or document-wide command so it only targets pages belonging to `allowedPageIds`.
 * Returns `null` if the command does not affect any page in `allowedPageIds`.
 */
export function splitCommandForSection(command: Command, allowedPageIds: ReadonlySet<string>): Command | null {
  const cloned = cloneValue(command)
  switch (cloned.kind) {
    case 'rotatePages':
    case 'deletePages':
    case 'movePages': {
      const kept = cloned.pageIds.filter((id) => allowedPageIds.has(id))
      if (kept.length === 0) return null
      return { ...cloned, pageIds: kept }
    }
    case 'deleteTextMatches': {
      const kept = cloned.targets.filter((t) => allowedPageIds.has(t.pageId))
      if (kept.length === 0) return null
      return { ...cloned, targets: kept }
    }
    case 'editTextMatches': {
      const kept = cloned.request.targets.filter((t) => allowedPageIds.has(t.pageId))
      if (kept.length === 0) return null
      return { ...cloned, request: { ...cloned.request, targets: kept } }
    }
    case 'deleteImagesMany':
    case 'moveImagesMany':
    case 'replaceImagesMany': {
      const kept = cloned.targets.filter((t) => allowedPageIds.has(t.pageId))
      if (kept.length === 0) return null
      return { ...cloned, targets: kept }
    }
    case 'transformVectorsMany':
    case 'restyleVectorsMany':
    case 'deleteVectors': {
      const kept = cloned.targets.filter((t) => allowedPageIds.has(t.pageId))
      if (kept.length === 0) return null
      return { ...cloned, targets: kept }
    }
    case 'deleteObjects':
    case 'moveObjects': {
      const images = cloned.selection.images.filter((i) => allowedPageIds.has(i.pageId))
      const text = cloned.selection.text.filter((t) => allowedPageIds.has(t.pageId))
      const vectors = cloned.selection.vectors.filter((v) => allowedPageIds.has(v.pageId))
      if (images.length === 0 && text.length === 0 && vectors.length === 0) return null
      return { ...cloned, selection: { images, text, vectors } }
    }
    case 'applyTheme': {
      if (!cloned.request.pageIds) return { ...cloned, request: { ...cloned.request, pageIds: [...allowedPageIds], scope: 'pages' } }
      const kept = cloned.request.pageIds.filter((id) => allowedPageIds.has(id))
      if (kept.length === 0) return null
      return { ...cloned, request: { ...cloned.request, pageIds: kept } }
    }
    case 'setCustomBackground': {
      if (!cloned.pageIds) return { ...cloned, pageIds: [...allowedPageIds], scope: 'pages' }
      const kept = cloned.pageIds.filter((id) => allowedPageIds.has(id))
      if (kept.length === 0) return null
      return { ...cloned, pageIds: kept }
    }
    case 'removeTheme': {
      if (!cloned.pageIds) return { ...cloned, pageIds: [...allowedPageIds] }
      const kept = cloned.pageIds.filter((id) => allowedPageIds.has(id))
      if (kept.length === 0) return null
      return { ...cloned, pageIds: kept }
    }
    default: {
      if ('pageId' in cloned && typeof cloned.pageId === 'string') {
        return allowedPageIds.has(cloned.pageId) ? cloned : null
      }
      return cloned
    }
  }
}

/**
 * Remap any PageId references inside a serialized command JSON object using `mapping`.
 */
export function remapPageIdsDeep<T>(value: T, mapping: ReadonlyMap<string, string>): T {
  if (typeof value === 'string') {
    return (mapping.get(value) ?? value) as T
  }
  if (Array.isArray(value)) {
    return value.map((item) => remapPageIdsDeep(item, mapping)) as T
  }
  if (value instanceof Uint8Array || value === null || typeof value !== 'object') {
    return value
  }
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if ((key === 'pageId' || key === 'before') && typeof entry === 'string') {
      out[key] = mapping.get(entry) ?? entry
    } else if (key === 'pageIds' && Array.isArray(entry)) {
      out[key] = entry.map((id) => (typeof id === 'string' ? (mapping.get(id) ?? id) : id))
    } else {
      out[key] = remapPageIdsDeep(entry, mapping)
    }
  }
  return out as T
}

export function bundleZip(entries: ReadonlyArray<{ name: string; bytes: Uint8Array }>): Uint8Array {
  const files: Record<string, Uint8Array> = {}
  const used = new Set<string>()
  for (const entry of entries) {
    const safeName = disambiguateFilename(entry.name, used)
    used.add(safeName)
    files[safeName] = entry.bytes
  }
  // Store mode (level 0) avoids wasting CPU re-compressing already-compressed PDF streams.
  return zipSync(files, { level: 0 })
}
