import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/Button.tsx'
import { Dialog, DialogActions } from '@/components/ui/Dialog.tsx'
import { Input } from '@/components/ui/Field.tsx'
import { Notice } from '@/components/ui/Text.tsx'
import { useSectionsStore } from '@/stores/sectionsStore.ts'

export function ExportDialog() {
  const { exportDialog, sections, updateExportDialog, closeExportDialog, exportMerged, exportAllAsZip } =
    useSectionsStore()
  const [localError, setLocalError] = useState<string | null>(null)
  if (!exportDialog.open) return null

  const { mode, mergedName, zipName, suffix, includeHistory, optimize, exporting, error } = exportDialog
  const isMerged = mode === 'merged'

  async function submit(event: FormEvent) {
    event.preventDefault()
    setLocalError(null)
    if (isMerged) {
      await exportMerged({ name: mergedName, includeHistory, optimize })
    } else {
      await exportAllAsZip({ zipName, suffix, includeHistory, optimize })
    }
  }

  return (
    <Dialog title="Export PDFs" titleId="export-pdfs-title">
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
        <div className="flex rounded-lg border border-separator bg-canvas p-1" role="tablist" aria-label="Export mode">
          <button
            type="button"
            role="tab"
            aria-selected={isMerged}
            className={`flex-1 cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${isMerged ? 'bg-surface text-ink-strong shadow-sm' : 'text-ink-muted hover:text-ink-strong'}`}
            onClick={() => updateExportDialog({ mode: 'merged', error: null })}
          >
            Single merged PDF
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!isMerged}
            className={`flex-1 cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${!isMerged ? 'bg-surface text-ink-strong shadow-sm' : 'text-ink-muted hover:text-ink-strong'}`}
            onClick={() => updateExportDialog({ mode: 'zip', error: null })}
          >
            Separate PDFs (.zip)
          </button>
        </div>

        {isMerged ? (
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-ink">
              Filename
              <Input
                value={mergedName}
                onChange={(e) => updateExportDialog({ mergedName: e.target.value })}
                placeholder="merged.pdf"
                autoFocus
              />
            </label>
            <p className="m-0 text-xs text-ink-muted">
              Combines all {sections.length} PDFs into one file with top-level bookmarks for each section.
            </p>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-strong">
              <input
                type="checkbox"
                checked={includeHistory}
                onChange={(e) => updateExportDialog({ includeHistory: e.target.checked })}
              />
              Include edit history &amp; section dividers (larger file)
            </label>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs font-medium text-ink">
              ZIP filename
              <Input
                value={zipName}
                onChange={(e) => updateExportDialog({ zipName: e.target.value })}
                placeholder="pdfs.zip"
                autoFocus
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-ink">
              Optional filename suffix
              <Input
                value={suffix}
                onChange={(e) => updateExportDialog({ suffix: e.target.value })}
                placeholder="e.g. _edited (leave empty to keep names)"
              />
            </label>
            <p className="m-0 text-xs text-ink-muted">
              Exports {sections.length} separate PDFs matching the current divider sections.
            </p>
            <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-strong">
              <input
                type="checkbox"
                checked={includeHistory}
                onChange={(e) => updateExportDialog({ includeHistory: e.target.checked })}
              />
              Include per-PDF edit history (original baselines &amp; branches)
            </label>
          </div>
        )}

        <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={optimize}
            onChange={(e) => updateExportDialog({ optimize: e.target.checked })}
          />
          Optimize output PDF streams
        </label>

        {(error || localError) && <Notice role="alert">{error || localError}</Notice>}

        <DialogActions>
          <Button disabled={exporting} onClick={closeExportDialog}>
            Cancel
          </Button>
          <Button type="submit" look="primary" disabled={exporting}>
            {exporting ? 'Exporting…' : isMerged ? 'Export merged PDF' : 'Export .zip'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}
