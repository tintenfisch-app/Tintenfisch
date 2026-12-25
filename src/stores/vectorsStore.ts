import { create } from 'zustand'
import { PageRange } from '@/lib/PageRange.ts'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { MULTI_SELECT_TOOLS, onToolChosen } from '@/stores/workspaceStore.ts'
import { hitVector, unionFrames, vectorCrossesBox, vectorEnclosedBy } from '@/components/vectors/vectorGeometry.ts'
import type {
  AffineMatrix,
  DocumentChange,
  Highlight,
  VectorDeleteTarget,
  VectorDisplaySegment,
  VectorGroupMatch,
  VectorMatchScope,
  VectorMatchStrictness,
  VectorShape,
  VectorStylePatch,
} from '@/types/protocol.ts'

export type VectorSelectMode = 'group' | 'individual'
export type MarqueeMode = 'window' | 'crossing'

export type VectorSelectionMap = Readonly<Record<string, readonly number[]>>

export function vectorMatchKey(match: VectorGroupMatch): string {
  return `${match.pageId}:${match.indices.join(',')}`
}

interface MatchQuery {
  sourcePageId: string
  sourceIndices: number[]
  scope: VectorMatchScope
  strictness: VectorMatchStrictness
  positionTolerance: number
  pageRangeText: string
}

interface VectorsStore {
  pages: Readonly<Record<string, readonly VectorShape[]>>
  selected: VectorSelectionMap
  activePageId: string | null
  selectMode: VectorSelectMode
  hovered: { pageId: string; index: number } | null
  customGroups: Readonly<Record<string, readonly number[]>>
  // Accurate cross-page matching popover state
  matchQuery: MatchQuery | null
  matches: readonly VectorGroupMatch[]
  checkedMatchKeys: readonly string[]
  searchingMatches: boolean
  notice: string | null
  selectedCount(): number
  selectedPageCount(): number
  selectedTargets(): VectorDeleteTarget[]
  selectedShapes(): VectorShape[]
  selectedShapesOnPage(pageId: string): VectorShape[]
  selectionBoundsOnPage(pageId: string): Highlight | null
  isSelected(pageId: string, index: number): boolean
  isMatchHighlighted(pageId: string, index: number): boolean
  load(pageId: string): Promise<void>
  setSelectMode(mode: VectorSelectMode): void
  setHovered(hovered: { pageId: string; index: number } | null): void
  clearSelection(): void
  selectAt(pageId: string, x: number, y: number, cssScale: number, options?: { toggle?: boolean; forceIndividual?: boolean }): void
  selectInBox(pageId: string, box: Highlight, mode: MarqueeMode, additive?: boolean): void
  selectAllAcrossDocument(): Promise<void>
  groupSelected(): void
  ungroupSelected(): void
  // Accurate matching popover actions
  openFindMatching(scope: VectorMatchScope): Promise<void>
  updateMatchQuery(patch: Partial<Pick<MatchQuery, 'scope' | 'strictness' | 'positionTolerance' | 'pageRangeText'>>): Promise<void>
  toggleMatchKey(key: string): void
  checkAllMatches(): void
  checkNoMatches(): void
  addCheckedMatchesToSelection(): void
  deleteCheckedMatches(): Promise<void>
  closeMatchPopover(): void
  // Bulk edit actions (cross-page single undo step!)
  transformSelected(matrix: AffineMatrix): Promise<void>
  nudgeSelected(dx: number, dy: number): Promise<void>
  restyleSelected(style: VectorStylePatch): Promise<void>
  reshapeSelected(pageId: string, index: number, segments: VectorDisplaySegment[]): Promise<void>
  reorderSelected(order: 'front' | 'back'): Promise<void>
  removeSelected(): Promise<void>
  exportSelectedSvg(): Promise<string | null>
  insertSvg(pageId: string, svg: string, x: number, y: number): Promise<void>
  replaceSelectedWithSvg(svg: string): Promise<void>
  clear(): void
}

function expandGroup(
  pageId: string,
  shape: VectorShape,
  all: readonly VectorShape[],
  customGroups: Readonly<Record<string, readonly number[]>>,
): number[] {
  const custom = customGroups[pageId]
  if (custom) {
    const customId = custom[shape.index]
    if (customId && customId > 0) {
      return all.filter((candidate) => custom[candidate.index] === customId).map((candidate) => candidate.index)
    }
  }
  return all.filter((candidate) => candidate.groupId === shape.groupId).map((candidate) => candidate.index)
}

function cleanSelectionMap(map: VectorSelectionMap): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  for (const [pageId, indices] of Object.entries(map)) {
    const unique = [...new Set(indices)].sort((a, b) => a - b)
    if (unique.length > 0) out[pageId] = unique
  }
  return out
}

function resolvePageIds(rangeText: string): string[] | null {
  const trimmed = rangeText.trim()
  if (!trimmed) return null
  const doc = useDocumentStore.getState().document
  if (doc.phase !== 'ready') return null
  const parsed = PageRange.parse(trimmed, doc.pages.length)
  if (!parsed) return null
  return parsed.map((idx) => doc.pages[idx].id)
}

export const useVectorsStore = create<VectorsStore>()((set, get) => {
  let nextCustomGroupId = 1
  let matchSequence = 0

  const attempt = async (work: () => Promise<void>) => {
    try {
      await work()
    } catch (error) {
      if (!(error instanceof CancelledError)) set({ notice: (error as Error).message })
    }
  }

  const changed = async (change: DocumentChange) => {
    const documents = useDocumentStore.getState()
    if (change.dirtyPages.length > 0) {
      documents.touchPages(change.dirtyPages)
      documents.markChanged()
    }
    const loaded = get().pages
    const toReload = change.dirtyPages.filter((pageId) => pageId in loaded)
    await Promise.all(toReload.map((pageId) => get().load(pageId)))
  }

  const runMatchQuery = async (query: MatchQuery) => {
    const running = ++matchSequence
    const rangeText = query.pageRangeText.trim()
    const pageIds = resolvePageIds(rangeText)
    if (rangeText && !pageIds) {
      set({ matchQuery: query, searchingMatches: false, notice: 'Invalid page range (example: 2-10 or 1, 3-5)' })
      return
    }
    set({ matchQuery: query, searchingMatches: true, notice: null })
    try {
      const matches = await engine.request(
        {
          kind: 'matchingVectorGroups',
          pageId: query.sourcePageId,
          indices: query.sourceIndices,
          options: {
            scope: query.scope,
            strictness: query.strictness,
            positionTolerance: query.positionTolerance,
            pageIds,
          },
        },
        { group: 'matching-vectors' },
      )
      if (running !== matchSequence) return
      set({
        matches,
        checkedMatchKeys: matches.map(vectorMatchKey),
        searchingMatches: false,
      })
    } catch (error) {
      if (running !== matchSequence) return
      set({ searchingMatches: false })
      if (!(error instanceof CancelledError)) set({ notice: (error as Error).message })
    }
  }

  return {
    pages: {},
    selected: {},
    activePageId: null,
    // Default to Single mode on open per user preference (Ctrl+click to multi-select, Group to cluster).
    selectMode: 'individual',
    hovered: null,
    customGroups: {},
    matchQuery: null,
    matches: [],
    checkedMatchKeys: [],
    searchingMatches: false,
    notice: null,

    selectedCount() {
      return Object.values(get().selected).reduce((sum, list) => sum + list.length, 0)
    },

    selectedPageCount() {
      return Object.keys(get().selected).length
    },

    selectedTargets() {
      return Object.entries(get().selected)
        .filter(([, indices]) => indices.length > 0)
        .map(([pageId, indices]) => ({ pageId, indices: [...indices] }))
    },

    selectedShapes() {
      const { selected, pages } = get()
      const out: VectorShape[] = []
      for (const [pageId, indices] of Object.entries(selected)) {
        const shapes = pages[pageId] ?? []
        for (const idx of indices) {
          const shape = shapes[idx]
          if (shape) out.push(shape)
        }
      }
      return out
    },

    selectedShapesOnPage(pageId) {
      const indices = get().selected[pageId]
      if (!indices || indices.length === 0) return []
      const shapes = get().pages[pageId] ?? []
      return indices.map((idx) => shapes[idx]).filter((shape): shape is VectorShape => Boolean(shape))
    },

    selectionBoundsOnPage(pageId) {
      return unionFrames(get().selectedShapesOnPage(pageId).map((shape) => shape.frame))
    },

    isSelected(pageId, index) {
      return get().selected[pageId]?.includes(index) ?? false
    },

    isMatchHighlighted(pageId, index) {
      const { matchQuery, matches, checkedMatchKeys } = get()
      if (!matchQuery) return false
      const checked = new Set(checkedMatchKeys)
      return matches.some((match) => match.pageId === pageId && checked.has(vectorMatchKey(match)) && match.indices.includes(index))
    },

    async load(pageId) {
      await attempt(async () => {
        const shapes = await engine.request({ kind: 'vectors', pageId }, { group: `vectors-${pageId}` })
        const { pages, selected, activePageId } = get()
        let nextSelected = selected
        let nextActive = activePageId
        const existing = selected[pageId]
        if (existing) {
          const valid = existing.filter((idx) => idx < shapes.length)
          const copy = { ...selected }
          if (valid.length > 0) copy[pageId] = valid
          else {
            delete copy[pageId]
            if (activePageId === pageId) nextActive = Object.keys(copy)[0] ?? null
          }
          nextSelected = copy
        }
        set({ pages: { ...pages, [pageId]: shapes }, selected: nextSelected, activePageId: nextActive })
      })
    },

    setSelectMode(selectMode) {
      set({ selectMode, notice: null })
    },

    setHovered(hovered) {
      const current = get().hovered
      if (current?.pageId === hovered?.pageId && current?.index === hovered?.index) return
      set({ hovered })
    },

    clearSelection() {
      matchSequence++
      set({ selected: {}, activePageId: null, matchQuery: null, matches: [], checkedMatchKeys: [], searchingMatches: false, notice: null })
    },

    selectAt(pageId, x, y, cssScale, options = {}) {
      const shapes = get().pages[pageId] ?? []
      const hit = shapes.findLast((shape) => hitVector(shape, x, y, cssScale))
      if (!hit) {
        if (!options.toggle) get().clearSelection()
        return
      }
      const individual = options.forceIndividual || get().selectMode === 'individual'
      const picked = individual ? [hit.index] : expandGroup(pageId, hit, shapes, get().customGroups)

      if (options.toggle) {
        const next: Record<string, readonly number[]> = { ...get().selected }
        const current = new Set(next[pageId] ?? [])
        const allIncluded = picked.every((idx) => current.has(idx))
        for (const idx of picked) {
          if (allIncluded) current.delete(idx)
          else current.add(idx)
        }
        const sorted = [...current].sort((a, b) => a - b)
        if (sorted.length > 0) next[pageId] = sorted
        else delete next[pageId]
        set({
          selected: next,
          activePageId: sorted.length > 0 ? pageId : (Object.keys(next)[0] ?? null),
          notice: null,
        })
        return
      }

      set({
        selected: cleanSelectionMap({ [pageId]: picked }),
        activePageId: pageId,
        matchQuery: null,
        matches: [],
        checkedMatchKeys: [],
        notice: null,
      })
    },

    selectInBox(pageId, box, mode, additive = false) {
      const shapes = get().pages[pageId] ?? []
      const inside = shapes
        .filter((shape) => (mode === 'window' ? vectorEnclosedBy(shape, box) : vectorCrossesBox(shape, box)))
        .map((shape) => shape.index)

      if (additive) {
        const next: Record<string, readonly number[]> = { ...get().selected }
        const merged = [...new Set([...(next[pageId] ?? []), ...inside])].sort((a, b) => a - b)
        if (merged.length > 0) next[pageId] = merged
        set({ selected: next, activePageId: merged.length > 0 ? pageId : get().activePageId, notice: null })
        return
      }

      set({
        selected: cleanSelectionMap({ [pageId]: inside }),
        activePageId: inside.length > 0 ? pageId : null,
        matchQuery: null,
        matches: [],
        checkedMatchKeys: [],
        notice: null,
      })
    },

    async selectAllAcrossDocument() {
      const doc = useDocumentStore.getState().document
      if (doc.phase !== 'ready') return
      await attempt(async () => {
        const loaded = { ...get().pages }
        const missing = doc.pages.filter((page) => !(page.id in loaded))
        if (missing.length > 0) {
          const fetched = await Promise.all(
            missing.map(async (page) => ({
              pageId: page.id,
              shapes: await engine.request({ kind: 'vectors', pageId: page.id }),
            })),
          )
          for (const entry of fetched) loaded[entry.pageId] = entry.shapes
        }
        const selected: Record<string, number[]> = {}
        for (const page of doc.pages) {
          const shapes = loaded[page.id] ?? []
          if (shapes.length > 0) selected[page.id] = shapes.map((shape) => shape.index)
        }
        set({
          pages: loaded,
          selected,
          activePageId: Object.keys(selected)[0] ?? null,
          notice: null,
        })
      })
    },

    groupSelected() {
      const { activePageId, selected, customGroups } = get()
      const pageId = activePageId ?? Object.keys(selected)[0]
      if (!pageId) return
      const indices = selected[pageId]
      if (!indices || indices.length < 2) return
      const id = nextCustomGroupId++
      const pageMap = [...(customGroups[pageId] ?? [])]
      for (const idx of indices) pageMap[idx] = id
      set({ customGroups: { ...customGroups, [pageId]: pageMap }, selectMode: 'group', notice: null })
    },

    ungroupSelected() {
      const { activePageId, selected, customGroups } = get()
      const pageId = activePageId ?? Object.keys(selected)[0]
      if (!pageId) return
      const indices = selected[pageId]
      if (!indices) return
      const pageMap = [...(customGroups[pageId] ?? [])]
      for (const idx of indices) pageMap[idx] = 0
      set({ customGroups: { ...customGroups, [pageId]: pageMap }, selectMode: 'individual', notice: null })
    },

    async openFindMatching(scope) {
      const { activePageId, selected } = get()
      const sourcePageId = activePageId && selected[activePageId]?.length ? activePageId : Object.keys(selected)[0]
      if (!sourcePageId) return
      const sourceIndices = selected[sourcePageId]
      if (!sourceIndices || sourceIndices.length === 0) return
      const prev = get().matchQuery
      await runMatchQuery({
        sourcePageId,
        sourceIndices: [...sourceIndices],
        scope,
        strictness: prev?.strictness ?? 'exact',
        positionTolerance: prev?.positionTolerance ?? 4,
        pageRangeText: prev?.pageRangeText ?? '',
      })
    },

    async updateMatchQuery(patch) {
      const current = get().matchQuery
      if (!current) return
      await runMatchQuery({ ...current, ...patch })
    },

    toggleMatchKey(key) {
      const { checkedMatchKeys } = get()
      const next = checkedMatchKeys.includes(key) ? checkedMatchKeys.filter((entry) => entry !== key) : [...checkedMatchKeys, key]
      set({ checkedMatchKeys: next })
    },

    checkAllMatches() {
      set({ checkedMatchKeys: get().matches.map(vectorMatchKey) })
    },

    checkNoMatches() {
      set({ checkedMatchKeys: [] })
    },

    addCheckedMatchesToSelection() {
      const { selected, matches, checkedMatchKeys } = get()
      const checked = new Set(checkedMatchKeys)
      const next: Record<string, number[]> = {}
      for (const [pageId, indices] of Object.entries(selected)) next[pageId] = [...indices]
      for (const match of matches) {
        if (!checked.has(vectorMatchKey(match))) continue
        const list = next[match.pageId] ?? []
        next[match.pageId] = [...new Set([...list, ...match.indices])].sort((a, b) => a - b)
      }
      matchSequence++
      set({
        selected: cleanSelectionMap(next),
        matchQuery: null,
        matches: [],
        checkedMatchKeys: [],
        searchingMatches: false,
        notice: null,
      })
    },

    async deleteCheckedMatches() {
      const { matches, checkedMatchKeys } = get()
      const checked = new Set(checkedMatchKeys)
      const byPage = new Map<string, Set<number>>()
      for (const match of matches) {
        if (!checked.has(vectorMatchKey(match))) continue
        const setForPage = byPage.get(match.pageId) ?? new Set<number>()
        for (const idx of match.indices) setForPage.add(idx)
        byPage.set(match.pageId, setForPage)
      }
      const targets: VectorDeleteTarget[] = [...byPage.entries()].map(([pageId, setForPage]) => ({
        pageId,
        indices: [...setForPage].sort((a, b) => a - b),
      }))
      if (targets.length === 0) return
      matchSequence++
      await attempt(async () => {
        const change = await engine.request({ kind: 'deleteVectors', targets })
        set({ selected: {}, activePageId: null, matchQuery: null, matches: [], checkedMatchKeys: [], searchingMatches: false })
        await changed(change)
      })
    },

    closeMatchPopover() {
      matchSequence++
      set({ matchQuery: null, matches: [], checkedMatchKeys: [], searchingMatches: false, notice: null })
    },

    async transformSelected(matrix) {
      const targets = get().selectedTargets()
      if (targets.length === 0) return
      await attempt(async () => changed(await engine.request({ kind: 'transformVectorsMany', targets, matrix })))
    },

    async nudgeSelected(dx, dy) {
      await get().transformSelected({ a: 1, b: 0, c: 0, d: 1, e: dx, f: dy })
    },

    async restyleSelected(style) {
      const targets = get().selectedTargets()
      if (targets.length === 0) return
      await attempt(async () => changed(await engine.request({ kind: 'restyleVectorsMany', targets, style })))
    },

    async reshapeSelected(pageId, index, segments) {
      await attempt(async () => changed(await engine.request({ kind: 'reshapeVector', pageId, index, segments })))
    },

    async reorderSelected(order) {
      const { activePageId, selected } = get()
      const pageId = activePageId ?? Object.keys(selected)[0]
      if (!pageId) return
      const indices = selected[pageId]
      if (!indices || indices.length === 0) return
      await attempt(async () => {
        const change = await engine.request({ kind: 'reorderVectors', pageId, indices: [...indices], order })
        set({ selected: {}, activePageId: null })
        await changed(change)
      })
    },

    async removeSelected() {
      const targets = get().selectedTargets()
      if (targets.length === 0) return
      await attempt(async () => {
        const change = await engine.request({ kind: 'deleteVectors', targets })
        set({ selected: {}, activePageId: null, matchQuery: null, matches: [], checkedMatchKeys: [] })
        await changed(change)
      })
    },

    async exportSelectedSvg() {
      const { activePageId, selected } = get()
      const pageId = activePageId ?? Object.keys(selected)[0]
      if (!pageId) return null
      const indices = selected[pageId]
      if (!indices || indices.length === 0) return null
      try {
        return await engine.request({ kind: 'exportVectorsSvg', pageId, indices: [...indices] })
      } catch (error) {
        if (!(error instanceof CancelledError)) set({ notice: (error as Error).message })
        return null
      }
    },

    async insertSvg(pageId, svg, x, y) {
      await attempt(async () => changed(await engine.request({ kind: 'insertSvg', pageId, svg, x, y })))
    },

    async replaceSelectedWithSvg(svg) {
      const { activePageId, selected } = get()
      const pageId = activePageId ?? Object.keys(selected)[0]
      if (!pageId) return
      const indices = selected[pageId]
      if (!indices || indices.length === 0) return
      await attempt(async () => {
        const change = await engine.request({ kind: 'replaceVectorsWithSvg', pageId, indices: [...indices], svg })
        set({ selected: {}, activePageId: null })
        await changed(change)
      })
    },

    clear() {
      matchSequence++
      set({
        pages: {},
        selected: {},
        activePageId: null,
        hovered: null,
        customGroups: {},
        matchQuery: null,
        matches: [],
        checkedMatchKeys: [],
        searchingMatches: false,
        notice: null,
      })
    },
  }
})

onDocumentReplaced(() => useVectorsStore.getState().clear())

onToolChosen((tool) => {
  if (!MULTI_SELECT_TOOLS.includes(tool)) useVectorsStore.getState().clearSelection()
})
