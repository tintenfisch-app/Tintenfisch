import { create } from 'zustand'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { MULTI_SELECT_TOOLS, onToolChosen } from '@/stores/workspaceStore.ts'
import type { DocumentChange, Highlight, ImageMatch, VectorMatchScope } from '@/types/protocol.ts'

const BACKGROUND_SHARE = 0.5

export interface ImageChoice {
  pageId: string
  index: number
}

interface ImagesStore {
  pages: Readonly<Record<string, readonly Highlight[]>>
  selected: ImageChoice | null
  selectedMany: readonly ImageChoice[]
  matching: readonly ImageChoice[]
  allMatchingSelected: boolean
  matchScope: VectorMatchScope
  positionTolerance: number
  notice: string | null
  selectedFrame(): Highlight | null
  selectedTargets(): ImageMatch[]
  selectedCount(): number
  isSelected(choice: ImageChoice): boolean
  load(pageId: string): Promise<void>
  loadMatching(): Promise<void>
  findMatchingWithOptions(scope: VectorMatchScope, tolerance?: number): Promise<void>
  select(choice: ImageChoice | null): void
  toggleChoice(choice: ImageChoice): void
  setSelectedMany(choices: ImageChoice[]): void
  selectAllMatching(): Promise<void>
  selectSingle(): void
  selectAt(pageId: string, x: number, y: number): void
  selectInBox(pageId: string, box: Highlight, mode: 'window' | 'crossing', additive?: boolean, ignoreBackground?: boolean, pageArea?: number): void
  foregroundAt(pageId: string, x: number, y: number, pageArea: number): number | null
  anyAt(pageId: string, x: number, y: number): number | null
  insert(pageId: string, bytes: Uint8Array, x: number, y: number): Promise<void>
  move(choice: ImageChoice, frame: Highlight): Promise<void>
  nudgeSelected(dx: number, dy: number): Promise<void>
  replaceSelected(bytes: Uint8Array): Promise<void>
  removeSelected(): Promise<void>
  removeAllMatching(): Promise<void>
  clearSelection(): void
  reset(): void
}

function sameChoice(a: ImageChoice | null, b: ImageChoice | null): boolean {
  return a?.pageId === b?.pageId && a?.index === b?.index
}

function dedupeChoices(choices: readonly ImageChoice[]): ImageChoice[] {
  const seen = new Set<string>()
  const out: ImageChoice[] = []
  for (const choice of choices) {
    const key = `${choice.pageId}:${choice.index}`
    if (!seen.has(key)) {
      seen.add(key)
      out.push({ pageId: choice.pageId, index: choice.index })
    }
  }
  return out
}

function contains(frame: Highlight, x: number, y: number): boolean {
  const [dx, dy] = [x - frame.x, y - frame.y]
  const along = dx * Math.cos(frame.angle) + dy * Math.sin(frame.angle)
  const down = -dx * Math.sin(frame.angle) + dy * Math.cos(frame.angle)
  return along >= 0 && along <= frame.width && down >= 0 && down <= frame.height
}

function frameBounds(frame: Highlight): { x0: number; y0: number; x1: number; y1: number } {
  const cos = Math.cos(frame.angle)
  const sin = Math.sin(frame.angle)
  const corners = [
    [frame.x, frame.y],
    [frame.x + frame.width * cos, frame.y + frame.width * sin],
    [frame.x - frame.height * sin, frame.y + frame.height * cos],
    [frame.x + frame.width * cos - frame.height * sin, frame.y + frame.width * sin + frame.height * cos],
  ]
  const xs = corners.map(([cx]) => cx)
  const ys = corners.map(([, cy]) => cy)
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}

export const useImagesStore = create<ImagesStore>()((set, get) => {
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work()
    } catch (error) {
      if (!(error instanceof CancelledError)) set({ notice: (error as Error).message })
    }
  }

  const reloadDirty = async (dirtyPages: readonly string[]) => {
    useDocumentStore.getState().touchPages([...dirtyPages])
    const loaded = get().pages
    const toReload = dirtyPages.filter((pageId) => pageId in loaded)
    await Promise.all(toReload.map((pageId) => get().load(pageId)))
  }

  const changed = async (pageId: string, change: DocumentChange) => {
    useDocumentStore.getState().touchPages(change.dirtyPages)
    await get().load(pageId)
  }

  const indexAt = (pageId: string, x: number, y: number, largestArea: number): number | null => {
    const frames = get().pages[pageId] ?? []
    const index = frames.findLastIndex((frame) => frame.width * frame.height < largestArea && contains(frame, x, y))
    return index < 0 ? null : index
  }

  const fetchMatching = async (choice: ImageChoice): Promise<ImageChoice[] | null> => {
    const matches = await engine.request({ kind: 'matchingImages', ...choice }, { group: 'matching-images' })
    if (!sameChoice(get().selected, choice)) return null
    set({ matching: matches })
    return matches
  }

  return {
    pages: {},
    selected: null,
    selectedMany: [],
    matching: [],
    allMatchingSelected: false,
    matchScope: 'samePosition',
    positionTolerance: 4,
    notice: null,

    selectedFrame() {
      const { selected, pages } = get()
      return selected ? (pages[selected.pageId]?.[selected.index] ?? null) : null
    },

    selectedTargets() {
      const { selected, selectedMany, allMatchingSelected, matching } = get()
      if (selectedMany.length > 0) return dedupeChoices(selectedMany)
      if (allMatchingSelected && matching.length > 0) return dedupeChoices(matching)
      if (selected) return [{ pageId: selected.pageId, index: selected.index }]
      return []
    },

    selectedCount() {
      return get().selectedTargets().length
    },

    isSelected(choice) {
      const { selected, selectedMany, allMatchingSelected, matching } = get()
      if (sameChoice(selected, choice)) return true
      if (selectedMany.some((entry) => sameChoice(entry, choice))) return true
      return allMatchingSelected && matching.some((match) => sameChoice(match, choice))
    },

    async load(pageId) {
      await attempt(async () => {
        const frames = await engine.request({ kind: 'images', pageId }, { group: `images-${pageId}` })
        const { selected, selectedMany, pages, matching, allMatchingSelected } = get()
        const kept = selected?.pageId !== pageId || selected.index < frames.length ? selected : null
        const keptMany = selectedMany.filter((entry) => entry.pageId !== pageId || entry.index < frames.length)
        set({
          pages: { ...pages, [pageId]: frames },
          selected: kept ?? keptMany[0] ?? null,
          selectedMany: keptMany,
          matching: kept ? matching : [],
          allMatchingSelected: kept ? allMatchingSelected : false,
        })
      })
    },

    async loadMatching() {
      const choice = get().selected
      if (!choice) return
      await attempt(async () => {
        await fetchMatching(choice)
      })
    },

    async findMatchingWithOptions(scope, tolerance) {
      const choice = get().selected ?? get().selectedMany[0] ?? null
      if (!choice) return
      const positionTolerance = tolerance ?? get().positionTolerance
      set({ matchScope: scope, positionTolerance, notice: null })
      await attempt(async () => {
        const matches = await engine.request(
          { kind: 'matchingImagesWithOptions', ...choice, options: { scope, positionTolerance, pageIds: null } },
          { group: 'matching-images' },
        )
        if (matches.length > 1) {
          set({ matching: matches, selected: choice, selectedMany: matches, allMatchingSelected: true, notice: null })
        } else {
          set({
            matching: matches,
            allMatchingSelected: false,
            notice: scope === 'samePosition' ? 'No other matching images at this position' : 'No other matching images found',
          })
        }
      })
    },

    select(choice) {
      if (sameChoice(choice, get().selected) && get().selectedMany.length === 0 && !get().allMatchingSelected) return
      set({ selected: choice, selectedMany: [], matching: [], allMatchingSelected: false, notice: null })
    },

    toggleChoice(choice) {
      const base = get().selectedTargets()
      const exists = base.some((entry) => sameChoice(entry, choice))
      const next = exists ? base.filter((entry) => !sameChoice(entry, choice)) : [...base, choice]
      set({
        selected: next.length > 0 ? next[next.length - 1] : null,
        selectedMany: next.length > 1 ? next : [],
        matching: [],
        allMatchingSelected: false,
        notice: null,
      })
    },

    setSelectedMany(choices) {
      const deduped = dedupeChoices(choices)
      set({
        selected: deduped.length > 0 ? deduped[deduped.length - 1] : null,
        selectedMany: deduped.length > 1 ? deduped : [],
        matching: [],
        allMatchingSelected: false,
        notice: null,
      })
    },

    async selectAllMatching() {
      const choice = get().selected
      if (!choice) return
      await attempt(async () => {
        const matches = await fetchMatching(choice)
        if (!matches) return
        if (matches.length > 1) {
          set({ allMatchingSelected: true, selectedMany: [], notice: null })
        } else {
          set({ allMatchingSelected: false, notice: 'No other matching images found' })
        }
      })
    },

    selectSingle() {
      set({ allMatchingSelected: false, selectedMany: [], notice: null })
    },

    selectAt(pageId, x, y) {
      const index = indexAt(pageId, x, y, Infinity)
      get().select(index === null ? null : { pageId, index })
    },

    selectInBox(pageId, box, mode, additive = false, ignoreBackground = true, pageArea = Infinity) {
      const frames = get().pages[pageId] ?? []
      const bx0 = box.x
      const by0 = box.y
      const bx1 = box.x + box.width
      const by1 = box.y + box.height
      const hits: ImageChoice[] = []
      frames.forEach((frame, index) => {
        if (ignoreBackground && Number.isFinite(pageArea) && frame.width * frame.height >= pageArea * BACKGROUND_SHARE) {
          return
        }
        const b = frameBounds(frame)
        const match =
          mode === 'window'
            ? b.x0 >= bx0 && b.y0 >= by0 && b.x1 <= bx1 && b.y1 <= by1
            : b.x1 >= bx0 && b.x0 <= bx1 && b.y1 >= by0 && b.y0 <= by1
        if (match) hits.push({ pageId, index })
      })
      if (additive) {
        get().setSelectedMany([...get().selectedTargets(), ...hits])
      } else {
        get().setSelectedMany(hits)
      }
    },

    foregroundAt: (pageId, x, y, pageArea) => indexAt(pageId, x, y, pageArea * BACKGROUND_SHARE),

    anyAt: (pageId, x, y) => indexAt(pageId, x, y, Infinity),

    async insert(pageId, bytes, x, y) {
      await attempt(async () => {
        const { index, dirtyPages } = await engine.request({ kind: 'insertImage', pageId, bytes, x, y })
        await changed(pageId, { dirtyPages })
        get().select({ pageId, index })
      })
    },

    async move(choice, frame) {
      await attempt(async () => changed(choice.pageId, await engine.request({ kind: 'moveImage', ...choice, frame })))
    },

    async nudgeSelected(dx, dy) {
      const targets = get().selectedTargets()
      if (targets.length === 0 || (dx === 0 && dy === 0)) return
      if (targets.length === 1) {
        const target = targets[0]
        const frame = get().pages[target.pageId]?.[target.index]
        if (!frame) return
        await get().move(target, { ...frame, x: frame.x + dx, y: frame.y + dy })
        return
      }
      await attempt(async () => {
        const change = await engine.request({ kind: 'moveImagesMany', targets, dx, dy })
        await reloadDirty(change.dirtyPages)
      })
    },

    async replaceSelected(bytes) {
      const targets = get().selectedTargets()
      if (targets.length === 0) return
      if (targets.length === 1) {
        const choice = targets[0]
        await attempt(async () => changed(choice.pageId, await engine.request({ kind: 'replaceImage', ...choice, bytes })))
        return
      }
      await attempt(async () => {
        const change = await engine.request({ kind: 'replaceImagesMany', targets, bytes })
        await reloadDirty(change.dirtyPages)
      })
    },

    async removeSelected() {
      const { selected, selectedMany, allMatchingSelected, matching } = get()
      if (selectedMany.length > 1) {
        const targets = dedupeChoices(selectedMany)
        await attempt(async () => {
          const change = await engine.request({ kind: 'deleteImagesMany', targets })
          set({ selected: null, selectedMany: [], matching: [], allMatchingSelected: false })
          await reloadDirty(change.dirtyPages)
        })
        return
      }
      if (!selected) return
      if (allMatchingSelected && matching.length > 1) {
        await get().removeAllMatching()
        return
      }
      await attempt(async () => {
        const change = await engine.request({ kind: 'deleteImage', ...selected })
        set({ selected: null, selectedMany: [], matching: [], allMatchingSelected: false })
        await changed(selected.pageId, change)
      })
    },

    async removeAllMatching() {
      const choice = get().selected
      if (!choice) return
      await attempt(async () => {
        const change = await engine.request({ kind: 'deleteMatchingImages', ...choice })
        set({ selected: null, selectedMany: [], matching: [], allMatchingSelected: false })
        await reloadDirty(change.dirtyPages)
      })
    },

    clearSelection() {
      set({ selected: null, selectedMany: [], matching: [], allMatchingSelected: false, notice: null })
    },

    reset() {
      set({ pages: {}, selected: null, selectedMany: [], matching: [], allMatchingSelected: false, notice: null })
    },
  }
})

onDocumentReplaced(() => useImagesStore.getState().reset())

onToolChosen((tool) => {
  if (!MULTI_SELECT_TOOLS.includes(tool)) useImagesStore.getState().clearSelection()
})
