import { isTauri } from '@tauri-apps/api/core'
import { Button } from '@/components/ui/Button.tsx'
import { Icon } from '@/components/ui/Icon.tsx'
import { FileDownload } from '@/services/FileDownload.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'

export function SaveDocumentButton() {
  const state = useDocumentStore((store) => store.document)
  const sectionsCount = useSectionsStore((store) => store.sections.length)
  const openExportDialog = useSectionsStore((store) => store.openExportDialog)
  if (state.phase !== 'ready') return null
  const isMulti = sectionsCount >= 2
  const label = isMulti ? 'Export…' : isTauri() ? 'Save as…' : 'Download'

  async function save() {
    if (state.phase !== 'ready') return
    if (isMulti) {
      openExportDialog('merged')
      return
    }
    await FileDownload.offer(state.name, await useHistoryStore.getState().saveWithEmbeddedHistory())
  }

  return (
    <Button look="dark" className="max-md:px-2" aria-label={label} onClick={save}>
      <Icon name={isMulti ? 'export' : isTauri() ? 'save-floppy' : 'download'} />
      <span className="max-md:hidden">{label}</span>
    </Button>
  )
}
