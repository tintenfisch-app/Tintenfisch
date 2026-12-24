import { create } from 'zustand'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { onToolChosen } from '@/stores/workspaceStore.ts'
import { frameIntersects, hitVector, unionFrames } from '@/components/vectors/vectorGeometry.ts'
import type {
  AffineMatrix,
  DocumentChange,
  Highlight,
  VectorDeleteTarget,
  VectorDisplaySegment,
  VectorMatch,
  VectorShape,
  VectorStylePatch,
} from '@/types/protocol.ts'

export type VectorSelectMode = 'group' | 'individual'

export interface VectorSelection {
  pageId: string
  indices: number[]
}

interface VectorsStore {
  pages: Readonly<Record<string, readonly VectorShape[]>>
  selected: VectorSelection | null
  matching: readonly VectorMatch[]
  allMatchingSelected: boolean
  selectMode: VectorSelectMode
  hovered: { pageId: string; index: number } | null
  customGroups: Readonly<Record<string, readonly number[]>>
  notice: string | null
  selectedShapes(): VectorShape[]
  selectionBounds(): Highlight | null
  isSelected(pageId: string, index: number): boolean
  load(pageId: string): Promise<void>
  setSelectMode(mode: VectorSelectMode): void
  setHovered(hovered: { pageId: string; index: number } | null): void
  select(selection: VectorSelection | null): void
  selectAt(pageId: string, x: number, y: number, cssScale: number, options?: { additive?: boolean; forceIndividual?: boolean }): void
  selectInBox(pageId: string, box: Highlight, additive?: boolean): void
  groupSelected(): void
  ungroupSelected(): void
  loadMatching(): Promise<void>
  selectAllMatching(): Promise<void>
  selectSingle(): void
  transformSelected(matrix: AffineMatrix): Promise<void>
  restyleSelected(style: VectorStylePatch): Promise<void>
  reshapeSelected(index: number, segments: VectorDisplaySegment[]): Promise<void>
  reorderSelected(order: 'front' | 'back'): Promise<void>
  removeSelected(): Promise<void>
  exportSelectedSvg(): Promise<string | null>
  insertSvg(pageId: string, svg: string, x: number, y: number): Promise<void>
  replaceSelectedWithSvg(svg: string): Promise<void>
  clear(): void
}

function sameSelection(a: VectorSelection | null, b: VectorSelection | null): boolean {
  if (!a || !b) return a === b
  return a.pageId === b.pageId && a.indices.length === b.indices.length && a.indices.every((v, i) => v === b.indices[i])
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

export const useVectorsStore = create<VectorsStore>()((set, get) => {
  let nextCustomGroupId = 1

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

  return {
    pages: {},
    selected: null,
    matching: [],
    allMatchingSelected: false,
    selectMode: 'group',
    hovered: null,
    customGroups: {},
    notice: null,

    selectedShapes() {
      const { selected, pages } = get()
      if (!selected) return []
      const shapes = pages[selected.pageId] ?? []
      return selected.indices.map((idx) => shapes[idx]).filter((shape): shape is VectorShape => Boolean(shape))
    },

    selectionBounds() {
      return unionFrames(get().selectedShapes().map((shape) => shape.frame))
    },

    isSelected(pageId, index) {
      const { selected, allMatchingSelected, matching } = get()
      if (selected?.pageId === pageId && selected.indices.includes(index)) return true
      return allMatchingSelected && matching.some((match) => match.pageId === pageId && match.index === index)
    },

    async load(pageId) {
      await attempt(async () => {
        const shapes = await engine.request({ kind: 'vectors', pageId }, { group: `vectors-${pageId}` })
        const { pages, selected, matching, allMatchingSelected } = get()
        let kept = selected
        if (selected?.pageId === pageId) {
          const valid = selected.indices.filter((idx) => idx < shapes.length)
          kept = valid.length > 0 ? { pageId, indices: valid } : null
        }
        set({
          pages: { ...pages, [pageId]: shapes },
          selected: kept,
          matching: kept ? matching : [],
          allMatchingSelected: kept ? allMatchingSelected : false,
        })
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

    select(selection) {
      if (sameSelection(selection, get().selected)) return
      set({ selected: selection, matching: [], allMatchingSelected: false, notice: null })
    },

    selectAt(pageId, x, y, cssScale, options = {}) {
      const shapes = get().pages[pageId] ?? []
      const hit = shapes.findLast((shape) => hitVector(shape, x, y, cssScale))
      if (!hit) {
        if (!options.additive) get().select(null)
        return
      }
      const individual = options.forceIndividual || get().selectMode === 'individual'
      const picked = individual ? [hit.index] : expandGroup(pageId, hit, shapes, get().customGroups)
      const current = get().selected
      if (options.additive && current?.pageId === pageId) {
        const nextSet = new Set(current.indices)
        const allIncluded = picked.every((idx) => nextSet.has(idx))
        for (const idx of picked) {
          if (allIncluded) nextSet.delete(idx)
          else nextSet.add(idx)
        }
        const indices = [...nextSet].sort((a, b) => a - b)
        get().select(indices.length > 0 ? { pageId, indices } : null)
        return
      }
      get().select({ pageId, indices: [...picked].sort((a, b) => a - b) })
    },

    selectInBox(pageId, box, additive = false) {
      const shapes = get().pages[pageId] ?? []
      const inside = shapes.filter((shape) => frameIntersects(shape.frame, box)).map((shape) => shape.index)
      const current = get().selected
      if (additive && current?.pageId === pageId) {
        const merged = [...new Set([...current.indices, ...inside])].sort((a, b) => a - b)
        get().select(merged.length > 0 ? { pageId, indices: merged } : null)
        return
      }
      get().select(inside.length > 0 ? { pageId, indices: inside.sort((a, b) => a - b) } : null)
    },

    groupSelected() {
      const { selected, customGroups } = get()
      if (!selected || selected.indices.length < 2) return
      const id = nextCustomGroupId++
      const pageMap = [...(customGroups[selected.pageId] ?? [])]
      for (const idx of selected.indices) {
        pageMap[idx] = id
      }
      set({ customGroups: { ...customGroups, [selected.pageId]: pageMap }, selectMode: 'group', notice: null })
    },

    ungroupSelected() {
      const { selected, customGroups } = get()
      if (!selected) return
      const pageMap = [...(customGroups[selected.pageId] ?? [])]
      for (const idx of selected.indices) {
        pageMap[idx] = 0
      }
      set({ customGroups: { ...customGroups, [selected.pageId]: pageMap }, selectMode: 'individual', notice: null })
    },

    async loadMatching() {
      const { selected } = get()
      if (!selected || selected.indices.length !== 1) return
      const index = selected.indices[0]
      await attempt(async () => {
        const matches = await engine.request({ kind: 'matchingVectors', pageId: selected.pageId, index }, { group: 'matching-vectors' })
        if (!sameSelection(get().selected, selected)) return
        set({ matching: matches })
      })
    },

    async selectAllMatching() {
      const { selected } = get()
      if (!selected || selected.indices.length === 0) return
      const anchor = selected.indices[0]
      await attempt(async () => {
        const matches = await engine.request({ kind: 'matchingVectors', pageId: selected.pageId, index: anchor }, { group: 'matching-vectors' })
        if (!sameSelection(get().selected, selected)) return
        if (matches.length > 1) {
          set({ matching: matches, allMatchingSelected: true, notice: null })
        } else {
          set({ matching: matches, allMatchingSelected: false, notice: 'No other matching shapes found' })
        }
      })
    },

    selectSingle() {
      set({ allMatchingSelected: false, notice: null })
    },

    async transformSelected(matrix) {
      const { selected } = get()
      if (!selected || selected.indices.length === 0) return
      await attempt(async () => changed(await engine.request({ kind: 'transformVectors', pageId: selected.pageId, indices: selected.indices, matrix })))
    },

    async restyleSelected(style) {
      const { selected } = get()
      if (!selected || selected.indices.length === 0) return
      await attempt(async () => changed(await engine.request({ kind: 'restyleVectors', pageId: selected.pageId, indices: selected.indices, style })))
    },

    async reshapeSelected(index, segments) {
      const { selected } = get()
      if (!selected) return
      await attempt(async () => changed(await engine.request({ kind: 'reshapeVector', pageId: selected.pageId, index, segments })))
    },

    async reorderSelected(order) {
      const { selected } = get()
      if (!selected || selected.indices.length === 0) return
      await attempt(async () => {
        const change = await engine.request({ kind: 'reorderVectors', pageId: selected.pageId, indices: selected.indices, order })
        set({ selected: null, matching: [], allMatchingSelected: false })
        await changed(change)
      })
    },

    async removeSelected() {
      const { selected, allMatchingSelected, matching } = get()
      if (!selected) return
      const targetsMap = new Map<string, number[]>()
      if (allMatchingSelected && matching.length > 1) {
        for (const match of matching) {
          const list = targetsMap.get(match.pageId) ?? []
          list.push(match.index)
          targetsMap.set(match.pageId, list)
        }
      } else {
        targetsMap.set(selected.pageId, selected.indices)
      }
      const targets: VectorDeleteTarget[] = [...targetsMap.entries()].map(([pageId, indices]) => ({ pageId, indices }))
      await attempt(async () => {
        const change = await engine.request({ kind: 'deleteVectors', targets })
        set({ selected: null, matching: [], allMatchingSelected: false })
        await changed(change)
      })
    },

    async exportSelectedSvg() {
      const { selected } = get()
      if (!selected || selected.indices.length === 0) return null
      try {
        return await engine.request({ kind: 'exportVectorsSvg', pageId: selected.pageId, indices: selected.indices })
      } catch (error) {
        if (!(error instanceof CancelledError)) set({ notice: (error as Error).message })
        return null
      }
    },

    async insertSvg(pageId, svg, x, y) {
      await attempt(async () => changed(await engine.request({ kind: 'insertSvg', pageId, svg, x, y })))
    },

    async replaceSelectedWithSvg(svg) {
      const { selected } = get()
      if (!selected || selected.indices.length === 0) return
      await attempt(async () => {
        const change = await engine.request({ kind: 'replaceVectorsWithSvg', pageId: selected.pageId, indices: selected.indices, svg })
        set({ selected: null, matching: [], allMatchingSelected: false })
        await changed(change)
      })
    },

    clear() {
      set({ pages: {}, selected: null, matching: [], allMatchingSelected: false, hovered: null, customGroups: {}, notice: null })
    },
  }
})

onDocumentReplaced(() => useVectorsStore.getState().clear())

onToolChosen((tool) => {
  if (tool !== 'shapes') useVectorsStore.setState({ selected: null, matching: [], allMatchingSelected: false, hovered: null, notice: null })
})
