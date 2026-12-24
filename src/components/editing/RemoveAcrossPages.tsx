import { Button } from '@/components/ui/Button.tsx'
import { Hint } from '@/components/ui/Text.tsx'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { matchKey, useTextMatchStore } from '@/stores/textMatchStore.ts'
import type { TextMatchMode } from '@/types/protocol.ts'

const MODES: { id: TextMatchMode; label: string }[] = [
  { id: 'exact', label: 'Same text' },
  { id: 'pattern', label: 'Pattern' },
  { id: 'footerBand', label: 'Footer area' },
]

export function RemoveAcrossPages() {
  const active = useEditingStore((state) => state.active)
  const isNewText = Boolean(useEditingStore.getState().session()?.origin)
  const document = useDocumentStore((state) => state.document)
  const pages = document.phase === 'ready' ? document.pages : []
  const { source, mode, marginPt, includeRules, includeImages, matches, selectedKeys, searching } = useTextMatchStore()
  const store = useTextMatchStore()

  const canStart = Boolean(active && !isNewText)
  if (!canStart && !source) return null

  const pageNumber = (pageId: string) => {
    const index = pages.findIndex((page) => page.id === pageId)
    return index >= 0 ? index + 1 : '?'
  }

  const selectedSet = new Set(selectedKeys)
  const selectedCount = matches.filter((match) => selectedSet.has(matchKey(match))).length

  return (
    <div className="flex flex-col gap-2" data-keeps-edit>
      <div className="grid grid-cols-3 gap-1" role="group" aria-label="Match mode">
        {MODES.map((entry) => {
          const chosen = source !== null && mode === entry.id
          return (
            <button
              key={entry.id}
              type="button"
              className={`min-h-7 cursor-pointer rounded border px-1.5 text-[11px] font-semibold transition-colors ${chosen ? 'border-primary bg-primary text-white' : 'border-field-border bg-white text-ink-strong hover:bg-hover'}`}
              onClick={() => void store.find(entry.id)}
            >
              {entry.label}
            </button>
          )
        })}
      </div>

      {!source && <Hint>Pick a mode to preview and remove this text or footer on other pages.</Hint>}

      {source && mode === 'footerBand' && (
        <div className="flex flex-col gap-1.5 rounded border border-separator bg-white/60 p-2">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-medium text-ink-strong">Bottom area height</span>
            <span className="text-ink-muted tabular-nums">{Math.round(marginPt ?? 60)} pt</span>
          </div>
          <input
            type="range"
            min={16}
            max={220}
            step={2}
            value={Math.round(marginPt ?? 60)}
            aria-label="Footer area height"
            onChange={(event) => void store.setMargin(Number(event.target.value))}
          />
          <label className="flex cursor-pointer items-center gap-2 text-[12px] text-ink">
            <input type="checkbox" checked={includeRules} onChange={(event) => void store.setIncludeRules(event.target.checked)} />
            Also remove horizontal lines
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-[12px] text-ink">
            <input type="checkbox" checked={includeImages} onChange={(event) => void store.setIncludeImages(event.target.checked)} />
            Also remove footer images
          </label>
        </div>
      )}

      {source && searching && <Hint>Scanning pages…</Hint>}

      {source && !searching && matches.length === 0 && <Hint>No matching items found.</Hint>}

      {source && !searching && matches.length > 0 && (
        <>
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-medium text-ink-strong">
              {selectedCount} of {matches.length} selected
            </span>
            <div className="flex items-center gap-2">
              <button type="button" className="cursor-pointer text-[11px] font-semibold text-primary hover:underline" onClick={store.selectAll}>
                All
              </button>
              <button type="button" className="cursor-pointer text-[11px] font-semibold text-primary hover:underline" onClick={store.selectNone}>
                None
              </button>
            </div>
          </div>

          <div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded border border-separator bg-white p-1">
            {matches.map((match) => {
              const key = matchKey(match)
              const checked = selectedSet.has(key)
              const extras = [
                match.ruleCount > 0 ? `${match.ruleCount} line${match.ruleCount === 1 ? '' : 's'}` : '',
                match.imageCount > 0 ? `${match.imageCount} image${match.imageCount === 1 ? '' : 's'}` : '',
              ].filter(Boolean)
              return (
                <label key={key} className="flex cursor-pointer items-start gap-2 rounded px-1.5 py-1 text-[12px] hover:bg-hover">
                  <input type="checkbox" className="mt-0.5" checked={checked} onChange={() => store.toggle(key)} />
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold text-ink-strong">Page {pageNumber(match.pageId)}</span>
                    {extras.length > 0 && <span className="ml-1.5 text-[11px] text-ink-muted">+{extras.join(', ')}</span>}
                    <span className="block truncate text-[11px] text-ink-muted">{match.text}</span>
                  </span>
                </label>
              )
            })}
          </div>

          <div className="flex items-center gap-2">
            <Button look="danger" className="flex-1" disabled={selectedCount === 0} onClick={() => void store.deleteSelected()}>
              Delete {selectedCount} {selectedCount === 1 ? 'match' : 'matches'}
            </Button>
            <Button look="quiet" onClick={store.clear}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
