import { Button } from '@/components/ui/Button.tsx'
import { Dialog, DialogActions } from '@/components/ui/Dialog.tsx'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useRedactionStore } from '@/stores/redactionStore.ts'

export function RedactionHistoryDialog() {
  const askClearHistory = useRedactionStore((state) => state.askClearHistory)
  const clearHistoryAfterRedaction = useRedactionStore((state) => state.clearHistoryAfterRedaction)
  const keepHistoryAfterRedaction = useRedactionStore((state) => state.keepHistoryAfterRedaction)
  const clearing = useHistoryStore((state) => state.clearing)
  if (!askClearHistory) return null

  return (
    <Dialog title="Clear edit history after redaction?" titleId="redaction-history-title" role="alertdialog">
      <p className="text-ink-body">
        Redactions have been applied to the document. Your in-app edit history and original copy in this browser still contain the content from before redaction.
      </p>
      <p className="text-ink-body">Clear history now to set this redacted PDF as the new baseline and remove the earlier copy from this browser?</p>
      <DialogActions>
        <Button disabled={clearing} onClick={() => keepHistoryAfterRedaction()}>
          Keep history
        </Button>
        <Button look="danger" autoFocus disabled={clearing} onClick={() => void clearHistoryAfterRedaction()}>
          {clearing ? 'Clearing…' : 'Clear history'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
