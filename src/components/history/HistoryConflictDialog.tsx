import { Button } from '@/components/ui/Button.tsx'
import { Dialog, DialogActions } from '@/components/ui/Dialog.tsx'
import { useHistoryStore } from '@/stores/historyStore.ts'

export function HistoryConflictDialog() {
  const conflict = useHistoryStore((state) => state.conflict)
  const replaying = useHistoryStore((state) => state.replaying)
  const revertConflict = useHistoryStore((state) => state.revertConflict)
  const dropConflict = useHistoryStore((state) => state.dropConflict)
  if (!conflict) return null

  return (
    <Dialog title="Edit replay conflict" titleId="history-conflict-title" role="alertdialog">
      <p className="text-ink-body">
        Stopped while {conflict.action}. Step <strong className="text-ink-strong">{conflict.entryLabel}</strong> could not be replayed cleanly.
      </p>
      <p className="rounded border border-separator bg-hover px-3 py-2 text-[13px] text-ink-strong">{conflict.message}</p>
      <DialogActions>
        <Button disabled={replaying} onClick={() => void revertConflict()}>
          Revert
        </Button>
        <Button look="danger" autoFocus disabled={replaying} onClick={() => void dropConflict()}>
          Drop conflicting edit
        </Button>
      </DialogActions>
    </Dialog>
  )
}
