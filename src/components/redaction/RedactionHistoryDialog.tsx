import { Button } from '@/components/ui/Button.tsx'
import { Dialog, DialogActions } from '@/components/ui/Dialog.tsx'
import { useHistoryStore } from '@/stores/historyStore.ts'
import { useRedactionStore } from '@/stores/redactionStore.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'

export function RedactionHistoryDialog() {
  const askClearHistory = useRedactionStore((state) => state.askClearHistory)
  const redactedSectionIds = useRedactionStore((state) => state.redactedSectionIds)
  const clearHistoryAfterRedaction = useRedactionStore((state) => state.clearHistoryAfterRedaction)
  const keepHistoryAfterRedaction = useRedactionStore((state) => state.keepHistoryAfterRedaction)
  const sections = useSectionsStore((state) => state.sections)
  const clearing = useHistoryStore((state) => state.clearing)
  if (!askClearHistory) return null

  const isPartial = sections.length >= 2 && redactedSectionIds.length > 0 && redactedSectionIds.length < sections.length
  const targetNames = isPartial
    ? sections.filter((s) => redactedSectionIds.includes(s.id)).map((s) => s.name)
    : []

  return (
    <Dialog title="Clear edit history after redaction?" titleId="redaction-history-title" role="alertdialog">
      {isPartial ? (
        <>
          <p className="text-ink-body">
            Redactions were applied to <strong className="font-bold text-ink-strong">{targetNames.join(', ')}</strong>. Their edit history and original copies still contain content from before redaction.
          </p>
          <p className="text-ink-body">
            Clear history for {targetNames.length === 1 ? 'this PDF' : 'these PDFs'} now? Other PDFs&apos; histories will stay intact.
          </p>
        </>
      ) : (
        <>
          <p className="text-ink-body">
            Redactions have been applied to the document. Your in-app edit history and original copy in this browser still contain the content from before redaction.
          </p>
          <p className="text-ink-body">Clear history now to set this redacted PDF as the new baseline and remove the earlier copy from this browser?</p>
        </>
      )}
      <DialogActions>
        <Button disabled={clearing} onClick={() => keepHistoryAfterRedaction()}>
          Keep history
        </Button>
        <Button look="danger" autoFocus disabled={clearing} onClick={() => void clearHistoryAfterRedaction()}>
          {clearing ? 'Clearing…' : isPartial ? 'Clear affected PDF history' : 'Clear history'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
