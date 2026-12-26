import { create } from 'zustand'
import { hasPdfHeader } from '@/lib/pdfHeader.ts'
import { documentLibrary, type StoredFile } from '@/services/DocumentLibrary.ts'
import { useAutoSaveStore } from '@/stores/autoSaveStore.ts'
import { onDocumentReplaced, useDocumentStore } from '@/stores/documentStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useToastStore } from '@/stores/toastStore.ts'

interface LibraryStore {
  files: StoredFile[]
  current: string | null
  missing: boolean
  deleting: StoredFile | null
  refresh(): Promise<void>
  openNew(name: string, bytes: Uint8Array): Promise<string | null>
  show(id: string): Promise<boolean>
  reloadLatest(): Promise<void>
  saveCopy(): Promise<string | null>
  goHome(): Promise<void>
  askToDelete(file: StoredFile | null): void
  confirmDelete(): Promise<void>
}

const copyName = (name: string) => `${name.replace(/\.pdf$/i, '')} (copy).pdf`

const report = (error: unknown) => useToastStore.getState().show('library', (error as Error).message)

export const useLibraryStore = create<LibraryStore>()((set, get) => {
  let loadedVersion = 0

  onDocumentReplaced((ready) => useAutoSaveStore.getState().track(ready ? get().current : null, loadedVersion))

  const leave = async () => {
    const autoSave = useAutoSaveStore.getState()
    await autoSave.flush()
    autoSave.track(null)
    useHistoryStore.getState().detach()
    set({ current: null })
  }

  return {
    files: [],
    current: null,
    missing: false,
    deleting: null,

    async refresh() {
      try {
        set({ files: await documentLibrary.list() })
      } catch (error) {
        report(error)
      }
    },

    async openNew(name, bytes) {
      if (!hasPdfHeader(bytes)) {
        report(new Error(`${name} is not a PDF file.`))
        return null
      }
      await leave()
      try {
        const documents = useDocumentStore.getState()
        await documents.open(name, bytes.slice())
        const opened = useDocumentStore.getState().document
        if (opened.phase === 'failed') {
          documents.close()
          throw new Error(`${name} could not be opened: ${opened.message}`)
        }
        const file = await documentLibrary.add(name, bytes)
        void globalThis.navigator?.storage?.persist?.()
        loadedVersion = file.modified
        set({ current: file.id, missing: false })
        useToastStore.getState().clear('library')
        useHistoryStore.getState().attach(file.id, bytes, null)
        if (opened.phase === 'ready') {
          await useHistoryStore.getState().inspectPieceInfoOnOpen(file.id, false)
          useAutoSaveStore.getState().track(file.id, file.modified)
        }
        return file.id
      } catch (error) {
        report(error)
        return null
      }
    },

    async show(id) {
      if (id === get().current) return true
      await leave()
      try {
        const stored = await documentLibrary.open(id)
        if (!stored) {
          useDocumentStore.getState().close()
          set({ missing: true })
          return false
        }
        loadedVersion = stored.file.modified
        const [original, history] = await Promise.all([
          documentLibrary.getOriginal(id),
          documentLibrary.getHistory(id),
        ])
        const hasLocalHistory = history !== null && Object.keys(history.nodes).length > 0
        set({ current: id, missing: false })
        useHistoryStore.getState().attach(id, original ?? stored.bytes, history)
        await useDocumentStore.getState().open(stored.file.name, stored.bytes)
        if (useDocumentStore.getState().document.phase === 'ready' && !hasLocalHistory) {
          await useHistoryStore.getState().inspectPieceInfoOnOpen(id, false)
        }
      } catch (error) {
        report(error)
      }
      return true
    },

    async reloadLatest() {
      const id = get().current
      if (!id) return
      set({ current: null })
      await get().show(id)
    },

    async saveCopy() {
      const documents = useDocumentStore.getState()
      if (documents.document.phase !== 'ready') return null
      try {
        const savedBytes = await useHistoryStore.getState().exportCleanCopy()
        const file = await documentLibrary.add(copyName(documents.document.name), savedBytes)
        loadedVersion = file.modified
        set({ current: file.id })
        useHistoryStore.getState().attach(file.id, savedBytes, null)
        useAutoSaveStore.getState().track(file.id, file.modified)
        return file.id
      } catch (error) {
        report(error)
        return null
      }
    },

    async goHome() {
      await leave()
      useDocumentStore.getState().close()
      await get().refresh()
    },

    askToDelete(file) {
      set({ deleting: file })
    },

    async confirmDelete() {
      const file = get().deleting
      if (!file) return
      set({ deleting: null })
      try {
        if (file.id === get().current) {
          await leave()
          useDocumentStore.getState().close()
        }
        await documentLibrary.remove(file.id)
        await get().refresh()
      } catch (error) {
        report(error)
      }
    },
  }
})
