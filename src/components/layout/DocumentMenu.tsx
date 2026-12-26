import { Icon } from '@/components/ui/Icon.tsx'
import { MenuButton, MenuItem } from '@/components/ui/Menu.tsx'
import { FileDownload } from '@/services/FileDownload.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useFontStore } from '@/stores/fontStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { usePrintStore } from '@/stores/printStore.ts'
import { useProtectionStore } from '@/stores/protectionStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'

export function DocumentMenu() {
  const doc = useDocumentStore((state) => state.document)
  if (doc.phase !== 'ready') return null
  const cleanName = `${doc.name.replace(/\.pdf$/i, '')}-clean.pdf`
  const entries = [
    {
      label: 'Save clean copy (no history)',
      icon: 'download',
      run: () => void useHistoryStore.getState().exportCleanCopy().then((bytes) => FileDownload.offer(cleanName, bytes)),
    },
    { label: 'Print', icon: 'print', run: () => usePrintStore.getState().openDialog() },
    { label: 'Protect with password', icon: 'lock', run: () => void useProtectionStore.getState().openDialog() },
    { label: 'Organize pages', icon: 'view-grid', run: () => useWorkspaceStore.getState().showRight('pages') },
    { label: 'Font downloads', icon: 'download', run: () => useFontStore.getState().review() },
  ] as const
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
