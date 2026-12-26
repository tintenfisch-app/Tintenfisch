import { Button } from '@/components/ui/Button.tsx'
import { Dialog, DialogActions } from '@/components/ui/Dialog.tsx'
import { useHistoryStore } from '@/stores/historyStore.ts'

export function PieceInfoMismatchDialog() {
  const mismatch = useHistoryStore((state) => state.pieceInfoMismatch)
  const busy = useHistoryStore((state) => state.replaying || state.clearing)
  const accept = useHistoryStore((state) => state.acceptEmbeddedHistoryAfterMismatch)
  const dismiss = useHistoryStore((state) => state.dismissMismatchKeepVisible)
  if (!mismatch) return null

  return (
    <Dialog title="Embedded history does not match this PDF" titleId="pieceinfo-mismatch-title" role="alertdialog">
      <p className="text-ink-body">
        This file contains Tintenfisch edit history, but the visible pages look different from when Tintenfisch last saved it—another PDF editor may have modified it.
      </p>
      <p className="text-ink-body">
        Keep the current visible PDF as a fresh baseline, or load the embedded edit history (which will discard the external changes from the displayed document).
      </p>
      <DialogActions>
        <Button disabled={busy} onClick={() => void accept()}>
          Load embedded history
        </Button>
        <Button look="primary" autoFocus disabled={busy} onClick={() => void dismiss()}>
          Keep visible PDF
        </Button>
      </DialogActions>
    </Dialog>
  )
}
