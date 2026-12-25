import { create } from 'zustand'
import { PageRange } from '@/lib/PageRange.ts'
import { buildReplacement, type ReplaceOptions, type UiReplaceMode } from '@/lib/textReplace.ts'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { useDocumentStore, onDocumentReplaced } from '@/stores/documentStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { useToastStore } from '@/stores/toastStore.ts'
import { useViewportStore } from '@/stores/viewportStore.ts'
import { MULTI_SELECT_TOOLS, onToolChosen } from '@/stores/workspaceStore.ts'
import type {
  BulkTextTarget,
  Highlight,
  TextAnchor,
  TextMatch,
  TextMatchMode,
  TextMatchTarget,
  TextStyle,
} from '@/types/protocol.ts'

export interface TextMatchProbe {
  pageId: string
  line: number
  mode: 'exact' | 'pattern'
  matches: readonly TextMatch[]
}

export interface LiveSyncState {
  pageId: string
  line: number
  mode: 'exact' | 'pattern'
  baseText: string
  currentText: string
  style: TextStyle | null
  offset: [number, number]
  matches: readonly TextMatch[]
}

export interface TextMatchSource {
  pageId: string
  line: number
}

export interface InlineRenameState {
  pageId: string
  line: number
  frame: Highlight
  originalText: string
  value: string
  mode: 'exact' | 'pattern'
  matches: readonly TextMatch[]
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
  pageRangeText: string
  matches: readonly TextMatch[]
  selectedKeys: readonly string[]
  searching: boolean
  // Multi-select text boxes via Ctrl+click across pages (separate from Find matching!)
  pickedBlocks: readonly TextMatch[]
  // VS Code-style Find & Replace state
  replaceMode: UiReplaceMode
  findText: string
  replaceText: string
  matchCase: boolean
  wholeWord: boolean
  preserveCase: boolean
  useRegex: boolean
  anchor: TextAnchor
  // VS Code-style inline F2 Rename state
  renaming: InlineRenameState | null
  // Background probe for MS Word-style floating mini-toolbar
  probe: TextMatchProbe | null
  // Live "Edit all" simultaneous editing across pages
  liveSync: LiveSyncState | null
  currentMatchIndex: number
  // Actions
  activeTargets(): TextMatch[]
  replaceOptions(): ReplaceOptions
  probeMatches(pageId: string, line: number, text: string): Promise<void>
  populateFromProbe(): void
  enterLiveSync(): Promise<void>
  updateLiveSync(patch: { text?: string; style?: TextStyle; offset?: [number, number] }): void
  commitLiveSync(): Promise<void>
  cancelLiveSync(): Promise<void>
  jumpToMatch(delta: number): void
  find(mode?: TextMatchMode): Promise<void>
  setMargin(marginPt: number): Promise<void>
  setIncludeRules(include: boolean): Promise<void>
  setIncludeImages(include: boolean): Promise<void>
  setPageRangeText(text: string): void
  toggle(key: string): void
  selectAll(): void
  selectNone(): void
  // Ctrl+click multi-text selection
  toggleBlockAt(pageId: string, x: number, y: number): Promise<boolean>
  clearPickedBlocks(): void
  // Replace / Rename / Bulk Style / Move / Resize / Delete
  setReplaceOptions(patch: Partial<ReplaceOptions>): void
  setAnchor(anchor: TextAnchor): void
  applyReplace(onlyKey?: string): Promise<void>
  applyStyle(style: TextStyle): Promise<void>
  applyOffset(dx: number, dy: number): Promise<void>
  applyWidth(width: number): Promise<void>
  deleteSelected(): Promise<void>
  // Inline F2 Rename
  startRename(): Promise<void>
  setRenameValue(value: string): void
  setRenameMode(mode: 'exact' | 'pattern'): Promise<void>
  commitRename(): Promise<void>
  cancelRename(): void
  clear(): void
}

const showNotice = (error: unknown) => useToastStore.getState().show('editing', (error as Error).message)

function filterByPageRange(matches: readonly TextMatch[], rangeText: string): TextMatch[] {
  const trimmed = rangeText.trim()
  if (!trimmed) return [...matches]
  const doc = useDocumentStore.getState().document
  if (doc.phase !== 'ready') return [...matches]
  const parsed = PageRange.parse(trimmed, doc.pages.length)
  if (!parsed) return [...matches]
  const allowed = new Set(parsed.map((idx) => doc.pages[idx].id))
  return matches.filter((match) => allowed.has(match.pageId))
}

/**
 * In Pattern mode, preserve each page's own digit runs when the edited text keeps
 * the same number of digit runs (e.g. "Page 1 of 29" -> "Pg 1/29" yields "Pg 2/29").
 * Otherwise mirror the exact literal text typed by the user.
 */
export function syncPatternText(baseText: string, editedText: string, targetText: string): string {
  const baseRuns = baseText.match(/\d+/g) ?? []
  const editedRuns = editedText.match(/\d+/g) ?? []
  const targetRuns = targetText.match(/\d+/g) ?? []
  if (baseRuns.length === 0 || baseRuns.length !== editedRuns.length || targetRuns.length !== editedRuns.length) {
    return editedText
  }
  let idx = 0
  return editedText.replace(/\d+/g, () => targetRuns[idx++] ?? '')
}

function mergeStyle(base: TextStyle | null, patch: TextStyle): TextStyle {
  return {
    font: patch.font !== undefined ? patch.font : base?.font,
    bold: patch.bold !== undefined ? patch.bold : base?.bold,
    italic: patch.italic !== undefined ? patch.italic : base?.italic,
    size: patch.size !== undefined ? patch.size : base?.size,
    color: patch.color !== undefined ? patch.color : base?.color,
  }
}

export const useTextMatchStore = create<TextMatchStore>()((set, get) => {
  let sequence = 0
  let probeSequence = 0

  const runSearch = async (source: TextMatchSource, mode: TextMatchMode, marginPt: number | null, includeRules: boolean, includeImages: boolean) => {
    const running = ++sequence
    const nextReplaceMode: UiReplaceMode = mode === 'pattern' ? 'pattern' : mode === 'footerBand' ? 'substring' : 'full'
    set({
      source,
      mode,
      marginPt,
      includeRules,
      includeImages,
      replaceMode: get().source === null || get().mode !== mode ? nextReplaceMode : get().replaceMode,
      searching: true,
    })
    try {
      const raw = await engine.request(
        { kind: 'matchingText', pageId: source.pageId, line: source.line, mode, options: { marginPt, includeRules, includeImages } },
        { group: 'text-match' },
      )
      if (running !== sequence) return
      const matches = filterByPageRange(raw, get().pageRangeText)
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

  const afterChange = (dirtyPages: string[]) => {
    const documents = useDocumentStore.getState()
    if (dirtyPages.length > 0) documents.touchPages(dirtyPages)
    documents.markChanged()
    void documents.refreshPages()
  }

  return {
    source: null,
    mode: 'exact',
    marginPt: null,
    includeRules: true,
    includeImages: false,
    pageRangeText: '',
    matches: [],
    selectedKeys: [],
    searching: false,
    pickedBlocks: [],
    replaceMode: 'full',
    findText: '',
    replaceText: '',
    matchCase: false,
    wholeWord: false,
    preserveCase: false,
    useRegex: false,
    anchor: 'left',
    renaming: null,
    probe: null,
    liveSync: null,
    currentMatchIndex: 0,

    activeTargets() {
      const { matches, selectedKeys, pickedBlocks } = get()
      const chosen = new Set(selectedKeys)
      const map = new Map<string, TextMatch>()
      for (const match of matches) {
        if (chosen.has(matchKey(match))) map.set(matchKey(match), match)
      }
      for (const block of pickedBlocks) {
        map.set(matchKey(block), block)
      }
      return [...map.values()]
    },

    replaceOptions(): ReplaceOptions {
      const { replaceMode, findText, replaceText, matchCase, wholeWord, preserveCase, useRegex } = get()
      return { mode: replaceMode, find: findText, replaceWith: replaceText, matchCase, wholeWord, preserveCase, useRegex }
    },

    async probeMatches(pageId, line, text) {
      // Never clobber an active Edit all session with a background probe.
      if (get().liveSync) return
      const running = ++probeSequence
      try {
        const exact = await engine.request(
          { kind: 'matchingText', pageId, line, mode: 'exact', options: { marginPt: null, includeRules: false, includeImages: false } },
          { group: 'text-match-probe' },
        )
        if (running !== probeSequence) return
        if (exact.length > 1) {
          set({ probe: { pageId, line, mode: 'exact', matches: exact } })
          return
        }
        // Only 1 exact match: if it has digits (e.g. "Page 1 of 29"), automatically check pattern matches too.
        if (/\d/.test(text)) {
          const pattern = await engine.request(
            { kind: 'matchingText', pageId, line, mode: 'pattern', options: { marginPt: null, includeRules: false, includeImages: false } },
            { group: 'text-match-probe' },
          )
          if (running !== probeSequence) return
          if (pattern.length > 1) {
            set({ probe: { pageId, line, mode: 'pattern', matches: pattern } })
            return
          }
        }
        set({ probe: { pageId, line, mode: 'exact', matches: exact } })
      } catch (error) {
        if (running !== probeSequence) return
        if (!(error instanceof CancelledError)) set({ probe: null })
      }
    },

    populateFromProbe() {
      const { probe, pageRangeText } = get()
      if (!probe || probe.matches.length === 0) return
      const matches = filterByPageRange(probe.matches, pageRangeText)
      set({
        source: { pageId: probe.pageId, line: probe.line },
        mode: probe.mode,
        replaceMode: probe.mode === 'pattern' ? 'pattern' : 'full',
        matches,
        selectedKeys: matches.map(matchKey),
        currentMatchIndex: 0,
        searching: false,
      })
    },

    async enterLiveSync() {
      const editing = useEditingStore.getState()
      const session = editing.session()
      const { probe } = get()
      if (!session || session.origin) return
      let matches: readonly TextMatch[] = []
      let mode: 'exact' | 'pattern' = 'exact'
      if (probe && probe.pageId === session.pageId && probe.line === session.line && probe.matches.length > 1) {
        matches = probe.matches
        mode = probe.mode
      } else {
        try {
          const exact = await engine.request({
            kind: 'matchingText',
            pageId: session.pageId,
            line: session.line,
            mode: 'exact',
            options: { marginPt: null, includeRules: false, includeImages: false },
          })
          if (exact.length > 1) {
            matches = exact
          } else if (/\d/.test(session.text)) {
            const pattern = await engine.request({
              kind: 'matchingText',
              pageId: session.pageId,
              line: session.line,
              mode: 'pattern',
              options: { marginPt: null, includeRules: false, includeImages: false },
            })
            if (pattern.length > 1) {
              matches = pattern
              mode = 'pattern'
            }
          }
        } catch (error) {
          if (!(error instanceof CancelledError)) showNotice(error)
          return
        }
      }
      if (matches.length <= 1) return
      set({
        source: { pageId: session.pageId, line: session.line },
        mode,
        matches,
        selectedKeys: matches.map(matchKey),
        currentMatchIndex: Math.max(
          0,
          matches.findIndex((m) => m.pageId === session.pageId && m.lines.includes(session.line)),
        ),
        liveSync: {
          pageId: session.pageId,
          line: session.line,
          mode,
          baseText: session.text,
          currentText: session.text,
          style: null,
          offset: [0, 0],
          matches,
        },
      })
    },

    updateLiveSync(patch) {
      const current = get().liveSync
      if (!current) return
      const next: LiveSyncState = {
        ...current,
        currentText: patch.text ?? current.currentText,
        style: patch.style ? mergeStyle(current.style, patch.style) : current.style,
        offset: patch.offset ?? current.offset,
      }
      set({ liveSync: next })
    },

    async commitLiveSync() {
      const live = get().liveSync
      if (!live) return
      const targets: BulkTextTarget[] = live.matches.map((match) => {
        const raw = match.rawText ?? match.text
        return {
          pageId: match.pageId,
          lines: match.lines,
          replacementText: live.mode === 'pattern' ? syncPatternText(live.baseText, live.currentText, raw) : live.currentText,
        }
      })
      const hasTextChange = live.currentText !== live.baseText
      const hasOffset = live.offset[0] !== 0 || live.offset[1] !== 0
      set({ liveSync: null })
      await useEditingStore.getState().cancel()
      if (!hasTextChange && !live.style && !hasOffset) return
      try {
        const change = await engine.request({
          kind: 'editTextMatches',
          request: {
            targets,
            replace: hasTextChange ? { mode: { kind: 'exactPerTarget' }, anchor: get().anchor } : null,
            style: live.style,
            offset: hasOffset ? live.offset : null,
          },
        })
        get().clear()
        afterChange(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    async cancelLiveSync() {
      set({ liveSync: null })
      if (useEditingStore.getState().session()) {
        await useEditingStore.getState().cancel()
      }
    },

    jumpToMatch(delta) {
      const list = get().liveSync?.matches ?? get().matches
      if (list.length === 0) return
      const next = (get().currentMatchIndex + delta + list.length) % list.length
      set({ currentMatchIndex: next })
      const target = list[next]
      useViewportStore.getState().focusPage(target.pageId, target.frame.y)
    },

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

    setPageRangeText(pageRangeText) {
      set({ pageRangeText })
      const { source, mode, marginPt, includeRules, includeImages } = get()
      if (source) void runSearch(source, mode, marginPt, includeRules, includeImages)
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

    async toggleBlockAt(pageId, x, y) {
      try {
        const hit = await engine.request({ kind: 'hitText', pageId, x, y })
        if (!hit) return false
        const info = await engine.request({ kind: 'paragraphInfo', pageId, line: hit.line })
        const key = matchKey(info)
        const current = get().pickedBlocks
        const exists = current.some((entry) => matchKey(entry) === key)
        const next = exists ? current.filter((entry) => matchKey(entry) !== key) : [...current, info]
        if (useEditingStore.getState().session()) {
          await useEditingStore.getState().cancel()
        }
        set({ pickedBlocks: next })
        return true
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
        return false
      }
    },

    clearPickedBlocks() {
      set({ pickedBlocks: [] })
    },

    setReplaceOptions(patch) {
      const next: Partial<TextMatchStore> = {}
      if (patch.mode !== undefined) next.replaceMode = patch.mode
      if (patch.find !== undefined) next.findText = patch.find
      if (patch.replaceWith !== undefined) next.replaceText = patch.replaceWith
      if (patch.matchCase !== undefined) next.matchCase = patch.matchCase
      if (patch.wholeWord !== undefined) next.wholeWord = patch.wholeWord
      if (patch.preserveCase !== undefined) next.preserveCase = patch.preserveCase
      if (patch.useRegex !== undefined) next.useRegex = patch.useRegex
      set(next)
    },

    setAnchor(anchor) {
      set({ anchor })
    },

    async applyReplace(onlyKey) {
      const candidates = onlyKey ? get().activeTargets().filter((m) => matchKey(m) === onlyKey) : get().activeTargets()
      if (candidates.length === 0) return
      const options = get().replaceOptions()
      const targets: BulkTextTarget[] = []
      for (const match of candidates) {
        const result = buildReplacement(match.rawText ?? match.text, options)
        if (result.error) {
          showNotice(new Error(`Invalid regex: ${result.error}`))
          return
        }
        if (result.changed) {
          targets.push({ pageId: match.pageId, lines: match.lines, replacementText: result.text })
        }
      }
      if (targets.length === 0) return
      sequence++
      if (useEditingStore.getState().session()) await useEditingStore.getState().cancel()
      try {
        const change = await engine.request({
          kind: 'editTextMatches',
          request: {
            targets,
            replace: { mode: { kind: 'exactPerTarget' }, anchor: get().anchor },
          },
        })
        if (!onlyKey) get().clear()
        else set({ selectedKeys: get().selectedKeys.filter((k) => k !== onlyKey) })
        afterChange(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    async applyStyle(style) {
      const candidates = get().activeTargets()
      if (candidates.length === 0) return
      const targets: BulkTextTarget[] = candidates.map((m) => ({ pageId: m.pageId, lines: m.lines }))
      if (useEditingStore.getState().session()) await useEditingStore.getState().cancel()
      try {
        const change = await engine.request({ kind: 'editTextMatches', request: { targets, style } })
        afterChange(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    async applyOffset(dx, dy) {
      const candidates = get().activeTargets()
      if (candidates.length === 0 || (dx === 0 && dy === 0)) return
      const targets: BulkTextTarget[] = candidates.map((m) => ({ pageId: m.pageId, lines: m.lines }))
      if (useEditingStore.getState().session()) await useEditingStore.getState().cancel()
      try {
        const change = await engine.request({ kind: 'editTextMatches', request: { targets, offset: [dx, dy] } })
        afterChange(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    async applyWidth(width) {
      const candidates = get().activeTargets()
      if (candidates.length === 0 || width < 8) return
      const targets: BulkTextTarget[] = candidates.map((m) => ({ pageId: m.pageId, lines: m.lines }))
      if (useEditingStore.getState().session()) await useEditingStore.getState().cancel()
      try {
        const change = await engine.request({ kind: 'editTextMatches', request: { targets, width } })
        afterChange(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    async deleteSelected() {
      const { matches, selectedKeys, pickedBlocks, includeRules, includeImages } = get()
      const chosen = new Set(selectedKeys)
      const targets: TextMatchTarget[] = []
      const seen = new Set<string>()
      for (const match of matches) {
        const key = matchKey(match)
        if (!chosen.has(key) || seen.has(key)) continue
        seen.add(key)
        targets.push({
          pageId: match.pageId,
          lines: match.lines,
          includeRules: match.bandHeight !== null && includeRules,
          includeImages: match.bandHeight !== null && includeImages,
          bandHeight: match.bandHeight,
        })
      }
      for (const block of pickedBlocks) {
        const key = matchKey(block)
        if (seen.has(key)) continue
        seen.add(key)
        targets.push({
          pageId: block.pageId,
          lines: block.lines,
          includeRules: false,
          includeImages: false,
          bandHeight: null,
        })
      }
      if (targets.length === 0) return
      sequence++
      if (useEditingStore.getState().session()) {
        await useEditingStore.getState().cancel()
      }
      try {
        const change = await engine.request({ kind: 'deleteTextMatches', targets })
        get().clear()
        afterChange(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    async startRename() {
      const editing = useEditingStore.getState()
      const session = editing.session()
      const active = editing.active
      if (!session || session.origin || !active) return
      const originalText = session.text
      const { pageId, line } = session
      await editing.cancel()
      try {
        const matches = await engine.request(
          {
            kind: 'matchingText',
            pageId,
            line,
            mode: 'exact',
            options: { marginPt: null, includeRules: false, includeImages: false },
          },
          { group: 'text-rename' },
        )
        set({
          renaming: {
            pageId,
            line,
            frame: active.frame,
            originalText,
            value: originalText,
            mode: 'exact',
            matches,
          },
        })
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    setRenameValue(value) {
      const current = get().renaming
      if (!current) return
      set({ renaming: { ...current, value } })
    },

    async setRenameMode(mode) {
      const current = get().renaming
      if (!current) return
      try {
        const matches = await engine.request(
          {
            kind: 'matchingText',
            pageId: current.pageId,
            line: current.line,
            mode,
            options: { marginPt: null, includeRules: false, includeImages: false },
          },
          { group: 'text-rename' },
        )
        if (!get().renaming) return
        set({ renaming: { ...current, mode, matches } })
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    async commitRename() {
      const renaming = get().renaming
      if (!renaming) return
      set({ renaming: null })
      if (renaming.value === renaming.originalText) return
      const targets: BulkTextTarget[] = renaming.matches.map((match) => ({
        pageId: match.pageId,
        lines: match.lines,
      }))
      if (targets.length === 0) return
      const mode =
        renaming.mode === 'pattern'
          ? ({ kind: 'pattern', template: renaming.value } as const)
          : ({ kind: 'full', to: renaming.value } as const)
      try {
        const change = await engine.request({
          kind: 'editTextMatches',
          request: {
            targets,
            replace: { mode, anchor: get().anchor },
          },
        })
        afterChange(change.dirtyPages)
      } catch (error) {
        if (!(error instanceof CancelledError)) showNotice(error)
      }
    },

    cancelRename() {
      set({ renaming: null })
    },

    clear() {
      sequence++
      probeSequence++
      set({
        source: null,
        marginPt: null,
        matches: [],
        selectedKeys: [],
        pickedBlocks: [],
        searching: false,
        renaming: null,
        probe: null,
        liveSync: null,
        currentMatchIndex: 0,
      })
    },
  }
})

onDocumentReplaced(() => useTextMatchStore.getState().clear())

onToolChosen((tool) => {
  if (!MULTI_SELECT_TOOLS.includes(tool)) useTextMatchStore.getState().clear()
})
