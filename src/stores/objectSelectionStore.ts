import { create } from 'zustand'
import { PageRange } from '@/lib/PageRange.ts'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { matchKey, useTextMatchStore } from '@/stores/textMatchStore.ts'
import { useToastStore } from '@/stores/toastStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
import { MULTI_SELECT_TOOLS, onToolChosen } from '@/stores/workspaceStore.ts'
import type {
  Highlight,
  MixedObjectSelection,
  ObjectGroupMatch,
  TextMatch,
  VectorMatchScope,
  VectorMatchStrictness,
} from '@/types/protocol.ts'

export interface ObjectFilters {
  text: boolean
  images: boolean
  shapes: boolean
}

export interface ObjectMatchQuery {
  sourcePageId: string
  selection: MixedObjectSelection
  scope: VectorMatchScope
  positionTolerance: number
  vectorStrictness: VectorMatchStrictness
  textMode: 'exact' | 'pattern'
  pageRangeText: string
}

export function objectGroupKey(match: ObjectGroupMatch): string {
  const txt = match.textLines.map((ls) => ls.join(',')).join(';')
  return `${match.pageId}|i:${match.images.join(',')}|t:${txt}|v:${match.vectors.join(',')}`
}

interface ObjectSelectionStore {
  filters: ObjectFilters
  matchQuery: ObjectMatchQuery | null
  matches: readonly ObjectGroupMatch[]
  checkedKeys: readonly string[]
  searchingMatches: boolean
  notice: string | null
  counts(): { images: number; text: number; vectors: number; total: number }
  hasMixedSelection(): boolean
  selectionPayload(): MixedObjectSelection
  toggleFilter(kind: keyof ObjectFilters): void
  clearAll(): void
  deleteSelected(): Promise<void>
  moveSelected(dx: number, dy: number): Promise<void>
  selectAllAcrossDocument(): Promise<void>
  openFindMatching(scope: VectorMatchScope): Promise<void>
  updateMatchQuery(patch: Partial<Pick<ObjectMatchQuery, 'scope' | 'positionTolerance' | 'vectorStrictness' | 'textMode' | 'pageRangeText'>>): Promise<void>
  toggleMatchKey(key: string): void
  checkAllMatches(): void
  checkNoMatches(): void
  addCheckedMatchesToSelection(): Promise<void>
  deleteCheckedMatches(): Promise<void>
  closeMatchPopover(): void
}

const showNotice = (error: unknown) => useToastStore.getState().show('editing', (error as Error).message)

function parseAllowedPages(rangeText: string): string[] | null {
  const trimmed = rangeText.trim()
  if (!trimmed) return null
  const doc = useDocumentStore.getState().document
  if (doc.phase !== 'ready') return null
  const parsed = PageRange.parse(trimmed, doc.pages.length)
  if (!parsed) return null
  return parsed.map((idx) => doc.pages[idx].id)
}

function unionBoxes(items: readonly Highlight[]): Highlight | null {
  if (items.length === 0) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const frame of items) {
    const cos = Math.cos(frame.angle)
    const sin = Math.sin(frame.angle)
    const corners = [
      [frame.x, frame.y],
      [frame.x + frame.width * cos, frame.y + frame.width * sin],
      [frame.x - frame.height * sin, frame.y + frame.height * cos],
      [frame.x + frame.width * cos - frame.height * sin, frame.y + frame.width * sin + frame.height * cos],
    ]
    for (const [cx, cy] of corners) {
      minX = Math.min(minX, cx)
      minY = Math.min(minY, cy)
      maxX = Math.max(maxX, cx)
      maxY = Math.max(maxY, cy)
    }
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY), angle: 0 }
}

export function selectionBoundsOnPage(pageId: string): Highlight | null {
  const frames: Highlight[] = []
  const images = useImagesStore.getState()
  for (const target of images.selectedTargets()) {
    if (target.pageId === pageId) {
      const frame = images.pages[pageId]?.[target.index]
      if (frame) frames.push(frame)
    }
  }
  for (const block of useTextMatchStore.getState().pickedBlocks) {
    if (block.pageId === pageId) frames.push(block.frame)
  }
  const vecFrame = useVectorsStore.getState().selectionBoundsOnPage(pageId)
  if (vecFrame) frames.push(vecFrame)
  return unionBoxes(frames)
}

export const useObjectSelectionStore = create<ObjectSelectionStore>()((set, get) => {
  let matchSequence = 0

  const reloadDirty = async (dirtyPages: readonly string[]) => {
    const docs = useDocumentStore.getState()
    if (dirtyPages.length > 0) {
      docs.touchPages([...dirtyPages])
      docs.markChanged()
    }
    const imgStore = useImagesStore.getState()
    const vecStore = useVectorsStore.getState()
    const reloads: Promise<void>[] = []
    for (const pageId of dirtyPages) {
      if (pageId in imgStore.pages) reloads.push(imgStore.load(pageId))
      if (pageId in vecStore.pages) reloads.push(vecStore.load(pageId))
    }
    await Promise.all(reloads)
  }

  const runMatchQuery = async (query: ObjectMatchQuery) => {
    const seq = ++matchSequence
    set({ matchQuery: query, searchingMatches: true, notice: null })
    try {
      const pageIds = parseAllowedPages(query.pageRangeText)
      const matches = await engine.request(
        {
          kind: 'matchingObjectGroups',
          pageId: query.sourcePageId,
          selection: query.selection,
          options: {
            scope: query.scope,
            positionTolerance: query.positionTolerance,
            vectorStrictness: query.vectorStrictness,
            textMode: query.textMode,
            pageIds,
          },
        },
        { group: 'object-group-match' },
      )
      if (seq !== matchSequence) return
      set({
        matches,
        checkedKeys: matches.map(objectGroupKey),
        searchingMatches: false,
      })
    } catch (error) {
      if (seq !== matchSequence) return
      set({ searchingMatches: false })
      if (!(error instanceof CancelledError)) set({ notice: (error as Error).message })
    }
  }

  return {
    filters: { text: true, images: true, shapes: true },
    matchQuery: null,
    matches: [],
    checkedKeys: [],
    searchingMatches: false,
    notice: null,

    counts() {
      const images = useImagesStore.getState().selectedCount()
      const text = useTextMatchStore.getState().pickedBlocks.length
      const vectors = useVectorsStore.getState().selectedCount()
      return { images, text, vectors, total: images + text + vectors }
    },

    hasMixedSelection() {
      const { images, text, vectors } = get().counts()
      const kinds = (images > 0 ? 1 : 0) + (text > 0 ? 1 : 0) + (vectors > 0 ? 1 : 0)
      return kinds >= 2
    },

    selectionPayload(): MixedObjectSelection {
      return {
        images: useImagesStore.getState().selectedTargets(),
        text: useTextMatchStore.getState().pickedBlocks.map((b) => ({ pageId: b.pageId, lines: [...b.lines] })),
        vectors: useVectorsStore.getState().selectedTargets(),
      }
    },

    toggleFilter(kind) {
      const current = get().filters
      set({ filters: { ...current, [kind]: !current[kind] } })
    },

    clearAll() {
      matchSequence++
      useImagesStore.getState().clearSelection()
      useTextMatchStore.getState().clearPickedBlocks()
      useVectorsStore.getState().clearSelection()
      set({ matchQuery: null, matches: [], checkedKeys: [], searchingMatches: false, notice: null })
    },

    async deleteSelected() {
      const selection = get().selectionPayload()
      const hasAny = selection.images.length > 0 || selection.text.length > 0 || selection.vectors.length > 0
      if (!hasAny) return
      try {
        const change = await engine.request({ kind: 'deleteObjects', selection })
        get().clearAll()
        await reloadDirty(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    async moveSelected(dx, dy) {
      const selection = get().selectionPayload()
      const hasAny = selection.images.length > 0 || selection.text.length > 0 || selection.vectors.length > 0
      if (!hasAny || (dx === 0 && dy === 0)) return
      try {
        const change = await engine.request({ kind: 'moveObjects', selection, dx, dy })
        const movedBlocks = useTextMatchStore.getState().pickedBlocks.map((b) => ({
          ...b,
          frame: { ...b.frame, x: b.frame.x + dx, y: b.frame.y + dy },
        }))
        useTextMatchStore.setState({ pickedBlocks: movedBlocks })
        await reloadDirty(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    async selectAllAcrossDocument() {
      const doc = useDocumentStore.getState().document
      if (doc.phase !== 'ready') return
      const { filters } = get()
      if (filters.shapes) {
        await useVectorsStore.getState().selectAllAcrossDocument()
      }
      if (filters.images) {
        const imgStore = useImagesStore.getState()
        const allImages: { pageId: string; index: number }[] = []
        for (const page of doc.pages) {
          if (!(page.id in imgStore.pages)) await imgStore.load(page.id)
          const frames = useImagesStore.getState().pages[page.id] ?? []
          frames.forEach((_frame, index) => {
            allImages.push({ pageId: page.id, index })
          })
        }
        imgStore.setSelectedMany(allImages)
      }
      if (filters.text) {
        const map = new Map<string, TextMatch>()
        for (const page of doc.pages) {
          const paragraphs = await engine.request({ kind: 'textParagraphs', pageId: page.id })
          for (const paragraph of paragraphs) {
            map.set(matchKey(paragraph), paragraph)
          }
        }
        useTextMatchStore.setState({ pickedBlocks: [...map.values()] })
      }
    },

    async openFindMatching(scope) {
      const selection = get().selectionPayload()
      const sourcePageId =
        selection.images[0]?.pageId ??
        selection.text[0]?.pageId ??
        selection.vectors[0]?.pageId ??
        null
      if (!sourcePageId) return
      const pageSelection: MixedObjectSelection = {
        images: selection.images.filter((i) => i.pageId === sourcePageId),
        text: selection.text.filter((t) => t.pageId === sourcePageId),
        vectors: selection.vectors.filter((v) => v.pageId === sourcePageId),
      }
      await runMatchQuery({
        sourcePageId,
        selection: pageSelection,
        scope,
        positionTolerance: 4,
        vectorStrictness: 'exact',
        textMode: 'exact',
        pageRangeText: '',
      })
    },

    async updateMatchQuery(patch) {
      const current = get().matchQuery
      if (!current) return
      await runMatchQuery({ ...current, ...patch })
    },

    toggleMatchKey(key) {
      const { checkedKeys } = get()
      const next = checkedKeys.includes(key) ? checkedKeys.filter((k) => k !== key) : [...checkedKeys, key]
      set({ checkedKeys: next })
    },

    checkAllMatches() {
      set({ checkedKeys: get().matches.map(objectGroupKey) })
    },

    checkNoMatches() {
      set({ checkedKeys: [] })
    },

    async addCheckedMatchesToSelection() {
      const { matches, checkedKeys } = get()
      const chosen = new Set(checkedKeys)
      const picked = matches.filter((m) => chosen.has(objectGroupKey(m)))
      if (picked.length === 0) return

      const imgStore = useImagesStore.getState()
      const nextImages = [...imgStore.selectedTargets()]
      const vecStore = useVectorsStore.getState()
      const nextVectors: Record<string, number[]> = {}
      for (const [pageId, indices] of Object.entries(vecStore.selected)) {
        nextVectors[pageId] = [...indices]
      }
      const textMap = new Map<string, TextMatch>()
      for (const block of useTextMatchStore.getState().pickedBlocks) {
        textMap.set(matchKey(block), block)
      }

      for (const group of picked) {
        for (const index of group.images) {
          nextImages.push({ pageId: group.pageId, index })
        }
        if (group.vectors.length > 0) {
          const existing = nextVectors[group.pageId] ?? []
          nextVectors[group.pageId] = [...new Set([...existing, ...group.vectors])]
        }
        for (const lines of group.textLines) {
          if (lines.length === 0) continue
          const info = await engine.request({ kind: 'paragraphInfo', pageId: group.pageId, line: lines[0] })
          textMap.set(matchKey(info), info)
        }
      }

      imgStore.setSelectedMany(nextImages)
      useVectorsStore.setState({ selected: nextVectors, activePageId: picked[0].pageId })
      useTextMatchStore.setState({ pickedBlocks: [...textMap.values()] })
      get().closeMatchPopover()
    },

    async deleteCheckedMatches() {
      const { matches, checkedKeys } = get()
      const chosen = new Set(checkedKeys)
      const picked = matches.filter((m) => chosen.has(objectGroupKey(m)))
      if (picked.length === 0) return
      const selection: MixedObjectSelection = {
        images: [],
        text: [],
        vectors: [],
      }
      const vecMap = new Map<string, Set<number>>()
      for (const group of picked) {
        for (const index of group.images) {
          selection.images.push({ pageId: group.pageId, index })
        }
        for (const lines of group.textLines) {
          if (lines.length > 0) selection.text.push({ pageId: group.pageId, lines })
        }
        if (group.vectors.length > 0) {
          const setForPage = vecMap.get(group.pageId) ?? new Set<number>()
          for (const idx of group.vectors) setForPage.add(idx)
          vecMap.set(group.pageId, setForPage)
        }
      }
      for (const [pageId, indices] of vecMap) {
        selection.vectors.push({ pageId, indices: [...indices] })
      }
      try {
        const change = await engine.request({ kind: 'deleteObjects', selection })
        get().clearAll()
        await reloadDirty(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    closeMatchPopover() {
      matchSequence++
      set({ matchQuery: null, matches: [], checkedKeys: [], searchingMatches: false, notice: null })
    },
  }
})

onDocumentReplaced(() => useObjectSelectionStore.getState().clearAll())

onToolChosen((tool) => {
  if (!MULTI_SELECT_TOOLS.includes(tool)) {
    useObjectSelectionStore.getState().clearAll()
  }
})
