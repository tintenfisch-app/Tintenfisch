import { Icon } from '@/components/ui/Icon.tsx'
import { MenuButton, MenuItem } from '@/components/ui/Menu.tsx'
import { FileDownload } from '@/services/FileDownload.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useFontStore } from '@/stores/fontStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { usePrintStore } from '@/stores/printStore.ts'
import { useProtectionStore } from '@/stores/protectionStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'

export function DocumentMenu() {
  const doc = useDocumentStore((state) => state.document)
  const sectionsCount = useSectionsStore((state) => state.sections.length)
  const openExportDialog = useSectionsStore((state) => state.openExportDialog)
  if (doc.phase !== 'ready') return null
  const cleanName = `${doc.name.replace(/\.pdf$/i, '')}-clean.pdf`
  const isMulti = sectionsCount >= 2
  const entries = [
    ...(isMulti
      ? [
          {
            label: 'Export single merged PDF…',
            icon: 'export' as const,
            run: () => openExportDialog('merged'),
          },
          {
            label: 'Export separate PDFs (.zip)…',
            icon: 'download' as const,
            run: () => openExportDialog('zip'),
          },
        ]
      : []),
    {
      label: 'Save clean copy (no history)',
      icon: 'download' as const,
      run: () => void useHistoryStore.getState().exportCleanCopy().then((bytes) => FileDownload.offer(cleanName, bytes)),
    },
    { label: 'Print', icon: 'print' as const, run: () => usePrintStore.getState().openDialog() },
    { label: 'Protect with password', icon: 'lock' as const, run: () => void useProtectionStore.getState().openDialog() },
    { label: 'Organize pages', icon: 'view-grid' as const, run: () => useWorkspaceStore.getState().showRight('pages') },
    { label: 'Font downloads', icon: 'download' as const, run: () => useFontStore.getState().review() },
  ]
  return (
    <MenuButton icon="more" label="More options" opens="below">
      {(close) =>
        entries.map(({ label, icon, run }) => (
          <MenuItem
            key={label}
            onClick={() => {
              run()
              close()
            }}
          >
            <Icon name={icon} />
            {label}
          </MenuItem>
        ))
      }
    </MenuButton>
  )
}
