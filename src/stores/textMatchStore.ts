import { create } from 'zustand'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { useToastStore } from '@/stores/toastStore.ts'
import { onToolChosen } from '@/stores/workspaceStore.ts'
import type { TextMatch, TextMatchMode, TextMatchTarget } from '@/types/protocol.ts'

export interface TextMatchSource {
  pageId: string
  line: number
}

export function matchKey(match: TextMatch): string {
  return `${match.pageId}:${match.lines.join(',')}`
}

interface TextMatchStore {
  source: TextMatchSource | null
  mode: TextMatchMode
  marginPt: number | null
  includeRules: boolean
  includeImages: boolean
  matches: readonly TextMatch[]
  selectedKeys: readonly string[]
  searching: boolean
  find(mode?: TextMatchMode): Promise<void>
  setMargin(marginPt: number): Promise<void>
  setIncludeRules(include: boolean): Promise<void>
  setIncludeImages(include: boolean): Promise<void>
  toggle(key: string): void
  selectAll(): void
  selectNone(): void
  deleteSelected(): Promise<void>
  clear(): void
}

const showNotice = (error: unknown) => useToastStore.getState().show('editing', (error as Error).message)

export const useTextMatchStore = create<TextMatchStore>()((set, get) => {
  let sequence = 0

  const runSearch = async (source: TextMatchSource, mode: TextMatchMode, marginPt: number | null, includeRules: boolean, includeImages: boolean) => {
    const running = ++sequence
    set({ source, mode, marginPt, includeRules, includeImages, searching: true })
    try {
      const matches = await engine.request(
        { kind: 'matchingText', pageId: source.pageId, line: source.line, mode, options: { marginPt, includeRules, includeImages } },
        { group: 'text-match' },
      )
      if (running !== sequence) return
      const detectedBand = matches.find((match) => match.bandHeight !== null)?.bandHeight ?? marginPt
      set({
        matches,
        selectedKeys: matches.map(matchKey),
        marginPt: mode === 'footerBand' ? detectedBand : marginPt,
        searching: false,
      })
    } catch (error) {
      if (running !== sequence) return
      set({ searching: false })
      if (!(error instanceof CancelledError)) showNotice(error)
    }
  }

  const resolveSource = (): TextMatchSource | null => {
    const session = useEditingStore.getState().session()
    if (session && !session.origin) return { pageId: session.pageId, line: session.line }
    return get().source
  }

  return {
    source: null,
    mode: 'exact',
    marginPt: null,
    includeRules: true,
    includeImages: false,
    matches: [],
    selectedKeys: [],
    searching: false,

    async find(nextMode) {
      const source = resolveSource()
      if (!source) return
      const mode = nextMode ?? get().mode
      const marginPt = mode === 'footerBand' && mode === get().mode ? get().marginPt : null
      await runSearch(source, mode, marginPt, get().includeRules, get().includeImages)
    },

    async setMargin(marginPt) {
      const source = resolveSource()
      if (!source) return
      await runSearch(source, 'footerBand', marginPt, get().includeRules, get().includeImages)
    },

    async setIncludeRules(includeRules) {
      set({ includeRules })
      const { source, mode, marginPt, includeImages } = get()
      if (source && mode === 'footerBand') {
        await runSearch(source, mode, marginPt, includeRules, includeImages)
      }
    },

    async setIncludeImages(includeImages) {
      set({ includeImages })
      const { source, mode, marginPt, includeRules } = get()
      if (source && mode === 'footerBand') {
        await runSearch(source, mode, marginPt, includeRules, includeImages)
      }
    },

    toggle(key) {
      const { selectedKeys } = get()
      const next = selectedKeys.includes(key) ? selectedKeys.filter((entry) => entry !== key) : [...selectedKeys, key]
      set({ selectedKeys: next })
    },

    selectAll() {
      set({ selectedKeys: get().matches.map(matchKey) })
    },

    selectNone() {
      set({ selectedKeys: [] })
    },

    async deleteSelected() {
      const { matches, selectedKeys, includeRules, includeImages } = get()
      const chosen = new Set(selectedKeys)
      const targets: TextMatchTarget[] = matches
        .filter((match) => chosen.has(matchKey(match)))
        .map((match) => ({
          pageId: match.pageId,
          lines: match.lines,
          includeRules: match.bandHeight !== null && includeRules,
          includeImages: match.bandHeight !== null && includeImages,
          bandHeight: match.bandHeight,
        }))
      if (targets.length === 0) return
      sequence++
      if (useEditingStore.getState().session()) {
        await useEditingStore.getState().cancel()
      }
      try {
        const change = await engine.request({ kind: 'deleteTextMatches', targets })
        get().clear()
        const documents = useDocumentStore.getState()
        if (change.dirtyPages.length > 0) documents.touchPages(change.dirtyPages)
        documents.markChanged()
        void documents.refreshPages()
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    clear() {
      sequence++
      set({ source: null, marginPt: null, matches: [], selectedKeys: [], searching: false })
    },
  }
})

onDocumentReplaced(() => useTextMatchStore.getState().clear())

onToolChosen((tool) => {
  if (tool !== 'edit') useTextMatchStore.getState().clear()
})
