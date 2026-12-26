import type { IconName } from '@/components/ui/Icon.tsx'
import { IconButton } from '@/components/ui/IconButton.tsx'
import { PageNavigator } from '@/components/viewer/PageNavigator.tsx'
import { ZoomControls } from '@/components/viewer/ZoomControls.tsx'
import { useCommentsStore } from '@/stores/commentsStore.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useWorkspaceStore, type RightPanel } from '@/stores/workspaceStore.ts'

export function RightRail() {
  const { right, toggleRight } = useWorkspaceStore()
  const comments = useCommentsStore((state) => state.comments)
  const historyCount = useHistoryStore((state) => Object.keys(state.nodes).length)
  const document = useDocumentStore((state) => state.document)
  if (document.phase !== 'ready') return null
  const toggles: { panel: RightPanel; icon: IconName; label: string }[] = [
    { panel: 'design', icon: 'mask', label: 'Design themes' },
    { panel: 'comments', icon: 'comment', label: comments.length ? `Comments (${comments.length})` : 'Comments' },
    { panel: 'pages', icon: 'view-grid', label: 'Pages' },
    { panel: 'bookmarks', icon: 'bookmark', label: 'Bookmarks' },
    { panel: 'history', icon: 'history', label: historyCount ? `History (${historyCount})` : 'History' },
  ]
  return (
    <nav className="flex w-[51px] flex-none flex-col items-center border-l border-divider bg-surface py-2 max-md:hidden" aria-label="Panels and navigation">
      <div className="flex flex-col items-center gap-2 pb-2">
        {toggles.map(({ panel, icon, label }) => (
          <IconButton key={panel} icon={icon} label={label} tooltip="left" look={right === panel ? 'toggled' : null} pressed={right === panel} onClick={() => toggleRight(panel)} />
        ))}
      </div>
      <PageNavigator document={document} />
      <ZoomControls document={document} />
    </nav>
  )
}
