import { create } from 'zustand'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { MULTI_SELECT_TOOLS, onToolChosen } from '@/stores/workspaceStore.ts'
import type { DocumentChange, Highlight, ImageMatch, VectorMatchScope } from '@/types/protocol.ts'

export const BACKGROUND_SHARE = 0.5
export const AREA_TIER_FACTOR = 2.5

export interface ImageChoice {
  pageId: string
  index: number
}

interface ImagesStore {
  pages: Readonly<Record<string, readonly Highlight[]>>
  selected: ImageChoice | null
  focused: ImageChoice | null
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
  isFocused(choice: ImageChoice): boolean
  load(pageId: string): Promise<void>
  loadMatching(): Promise<void>
  findMatchingWithOptions(scope: VectorMatchScope, tolerance?: number): Promise<void>
  select(choice: ImageChoice | null): void
  focus(choice: ImageChoice | null): Promise<void>
  toggleChoice(choice: ImageChoice): void
  setSelectedMany(choices: ImageChoice[]): void
  selectAllMatching(): Promise<void>
  selectSingle(): void
  selectAt(pageId: string, x: number, y: number): void
  selectInBox(pageId: string, box: Highlight, mode: 'window' | 'crossing', additive?: boolean, ignoreBackground?: boolean, pageArea?: number): void
  foregroundAt(pageId: string, x: number, y: number, pageArea: number): number | null
  anyAt(pageId: string, x: number, y: number): number | null
  imageAboveAt(pageId: string, currentIndex: number, x: number, y: number, pageArea: number): number | null
  hitsAt(pageId: string, x: number, y: number): number[]
  cycleAt(pageId: string, x: number, y: number): number | null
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

function rankHits(frames: readonly Highlight[], indices: number[], foregroundLimit: number): number[] {
  if (indices.length <= 1) return indices
  const sortTier = (tier: number[]) => {
    if (tier.length <= 1) return tier
    const minArea = Math.min(...tier.map((idx) => frames[idx].width * frames[idx].height))
    const small: number[] = []
    const large: number[] = []
    for (const idx of tier) {
      const area = frames[idx].width * frames[idx].height
      if (area <= minArea * AREA_TIER_FACTOR) small.push(idx)
      else large.push(idx)
    }
    // Smallest foreground elements take priority (topmost draw order first),
    // followed by much larger enclosing overlays/watermarks (smallest area first, then topmost).
    small.sort((a, b) => b - a)
    large.sort((a, b) => {
      const diff = frames[a].width * frames[a].height - frames[b].width * frames[b].height
      return diff !== 0 ? diff : b - a
    })
    return [...small, ...large]
  }
  const fg: number[] = []
  const bg: number[] = []
  for (const idx of indices) {
    if (frames[idx].width * frames[idx].height < foregroundLimit) fg.push(idx)
    else bg.push(idx)
  }
  return [...sortTier(fg), ...sortTier(bg)]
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

  const rankedHitsAt = (pageId: string, x: number, y: number, largestArea: number): number[] => {
    const frames = get().pages[pageId] ?? []
    const matched: number[] = []
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i]
      if (frame.width * frame.height < largestArea && contains(frame, x, y)) {
        matched.push(i)
      }
    }
    return rankHits(frames, matched, largestArea)
  }

  const indexAt = (pageId: string, x: number, y: number, largestArea: number): number | null => {
    const hits = rankedHitsAt(pageId, x, y, largestArea)
    return hits.length > 0 ? hits[0] : null
  }

  const fetchMatching = async (choice: ImageChoice): Promise<ImageChoice[] | null> => {
    const matches = await engine.request({ kind: 'matchingImages', ...choice }, { group: 'matching-images' })
    if (!sameChoice(get().selected, choice)) return null
    set({ matching: matches })
    return matches
  }

  const syncFocused = (next: ImageChoice | null) => {
    const previous = get().focused
    if (sameChoice(previous, next)) return
    set({ focused: next })
    void attempt(async () => {
      const change = await engine.request(
        { kind: 'setFocusedImage', pageId: next?.pageId ?? null, index: next?.index ?? null },
        { group: 'focus-image' },
      )
      if (change.dirtyPages.length > 0) useDocumentStore.getState().touchPages(change.dirtyPages)
    })
  }

  return {
    pages: {},
    selected: null,
    focused: null,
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

    isFocused(choice) {
      return sameChoice(get().focused, choice)
    },

    async load(pageId) {
      await attempt(async () => {
        const frames = await engine.request({ kind: 'images', pageId }, { group: `images-${pageId}` })
        const { selected, focused, selectedMany, pages, matching, allMatchingSelected } = get()
        const kept = selected?.pageId !== pageId || selected.index < frames.length ? selected : null
        const keptMany = selectedMany.filter((entry) => entry.pageId !== pageId || entry.index < frames.length)
        const lostFocus = focused?.pageId === pageId && focused.index >= frames.length
        set({
          pages: { ...pages, [pageId]: frames },
          selected: kept ?? keptMany[0] ?? null,
          selectedMany: keptMany,
          matching: kept ? matching : [],
          allMatchingSelected: kept ? allMatchingSelected : false,
        })
        if (lostFocus) syncFocused(null)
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
      if (get().focused && !sameChoice(choice, get().focused)) syncFocused(null)
      if (sameChoice(choice, get().selected) && get().selectedMany.length === 0 && !get().allMatchingSelected) return
      set({ selected: choice, selectedMany: [], matching: [], allMatchingSelected: false, notice: null })
    },

    async focus(choice) {
      const previous = get().focused
      if (choice) {
        set({ selected: choice, focused: choice, selectedMany: [], matching: [], allMatchingSelected: false, notice: null })
      } else {
        set({ focused: null })
      }
      if (sameChoice(previous, choice)) return
      await attempt(async () => {
        const change = await engine.request(
          { kind: 'setFocusedImage', pageId: choice?.pageId ?? null, index: choice?.index ?? null },
          { group: 'focus-image' },
        )
        if (change.dirtyPages.length > 0) useDocumentStore.getState().touchPages(change.dirtyPages)
      })
    },

    toggleChoice(choice) {
      if (get().focused) syncFocused(null)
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
      if (get().focused && (deduped.length !== 1 || !sameChoice(deduped[0], get().focused))) {
        syncFocused(null)
      }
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
          syncFocused(null)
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

    imageAboveAt: (pageId, currentIndex, x, y, pageArea) => {
      const frames = get().pages[pageId] ?? []
      const hits = rankHits(
        frames,
        frames.reduce<number[]>((acc, frame, idx) => {
          if (contains(frame, x, y)) acc.push(idx)
          return acc
        }, []),
        pageArea * BACKGROUND_SHARE,
      )
      const currentPos = hits.indexOf(currentIndex)
      if (currentPos > 0) return hits[0]
      if (currentPos === -1 && hits.length > 0) return hits[0]
      return null
    },

    hitsAt: (pageId, x, y) => rankedHitsAt(pageId, x, y, Infinity),

    cycleAt: (pageId, x, y) => {
      const hits = rankedHitsAt(pageId, x, y, Infinity)
      if (hits.length === 0) return null
      const selected = get().selected
      const pos = selected?.pageId === pageId ? hits.indexOf(selected.index) : -1
      const next = hits[(pos + 1) % hits.length]
      get().select({ pageId, index: next })
      return next
    },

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
          set({ selected: null, focused: null, selectedMany: [], matching: [], allMatchingSelected: false })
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
        set({ selected: null, focused: null, selectedMany: [], matching: [], allMatchingSelected: false })
        await changed(selected.pageId, change)
      })
    },

    async removeAllMatching() {
      const choice = get().selected
      if (!choice) return
      await attempt(async () => {
        const change = await engine.request({ kind: 'deleteMatchingImages', ...choice })
        set({ selected: null, focused: null, selectedMany: [], matching: [], allMatchingSelected: false })
        await reloadDirty(change.dirtyPages)
      })
    },

    clearSelection() {
      syncFocused(null)
      set({ selected: null, selectedMany: [], matching: [], allMatchingSelected: false, notice: null })
    },

    reset() {
      set({ pages: {}, selected: null, focused: null, selectedMany: [], matching: [], allMatchingSelected: false, notice: null })
    },
  }
})

onDocumentReplaced(() => useImagesStore.getState().reset())

onToolChosen((tool) => {
  if (!MULTI_SELECT_TOOLS.includes(tool)) useImagesStore.getState().clearSelection()
})
