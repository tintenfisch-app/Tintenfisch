import { create } from 'zustand'
import { CancelledError, engine } from '@/services/EngineClient.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useProtectionStore } from '@/stores/protectionStore.ts'

interface RedactionStore {
  confirming: boolean
  applying: boolean
  askClearHistory: boolean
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
      const askClearHistory = useHistoryStore.getState().documentId !== null
      set({ applying: false, askClearHistory })
      documents.markChanged()
    } catch (error) {
      set({ applying: false, notice: error instanceof CancelledError ? null : (error as Error).message })
    }
  },

  async clearHistoryAfterRedaction() {
    set({ askClearHistory: false })
    await useHistoryStore.getState().clearHistoryWithCurrentBaseline()
  },

  keepHistoryAfterRedaction() {
    set({ askClearHistory: false })
  },

  reset() {
    set({ confirming: false, applying: false, askClearHistory: false, notice: null })
  },
}))

onDocumentReplaced(() => useRedactionStore.getState().reset())
