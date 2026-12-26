import { create } from 'zustand'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useProtectionStore } from '@/stores/protectionStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'

interface RedactionStore {
  confirming: boolean
  applying: boolean
  askClearHistory: boolean
  redactedSectionIds: string[]
  notice: string | null
  requestApply(): void
  cancel(): void
  apply(): Promise<void>
  clearHistoryAfterRedaction(): Promise<void>
  keepHistoryAfterRedaction(): void
  reset(): void
}

export const useRedactionStore = create<RedactionStore>()((set, get) => ({
  confirming: false,
  applying: false,
  askClearHistory: false,
  redactedSectionIds: [],
  notice: null,

  requestApply() {
    if (!get().applying && useProtectionStore.getState().permits('modifyContent')) set({ confirming: true, notice: null })
  },

  cancel() {
    set({ confirming: false })
  },

  async apply() {
    if (!get().confirming || get().applying) return
    set({ confirming: false, applying: true })
    try {
      const change = await engine.request({ kind: 'applyRedactions' })
      const documents = useDocumentStore.getState()
      documents.touchPages(change.dirtyPages)
      const sectionsState = useSectionsStore.getState()
      const redactedSectionIds = sectionsState.isMulti()
        ? [...new Set(change.dirtyPages.map((pid) => sectionsState.sectionForPage(pid)?.id).filter((id): id is string => Boolean(id)))]
        : []
      const askClearHistory = useHistoryStore.getState().documentId !== null
      set({ applying: false, askClearHistory, redactedSectionIds })
      documents.markChanged()
    } catch (error) {
      set({ applying: false, notice: error instanceof CancelledError ? null : (error as Error).message })
    }
  },

  async clearHistoryAfterRedaction() {
    const targetIds = get().redactedSectionIds
    set({ askClearHistory: false, redactedSectionIds: [] })
    const sectionsState = useSectionsStore.getState()
    if (sectionsState.isMulti() && targetIds.length > 0 && targetIds.length < sectionsState.sections.length) {
      for (const sid of targetIds) {
        await useHistoryStore.getState().clearSectionHistory(sid)
      }
      return
    }
    await useHistoryStore.getState().clearHistoryWithCurrentBaseline()
  },

  keepHistoryAfterRedaction() {
    set({ askClearHistory: false, redactedSectionIds: [] })
  },

  reset() {
    set({ confirming: false, applying: false, askClearHistory: false, redactedSectionIds: [], notice: null })
  },
}))

onDocumentReplaced(() => useRedactionStore.getState().reset())
