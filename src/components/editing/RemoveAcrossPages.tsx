import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button.tsx'
import { Select } from '@/components/ui/Field.tsx'
import { Swatch } from '@/components/ui/Swatch.tsx'
import { Hint } from '@/components/ui/Text.tsx'
import { buildReplacement, type UiReplaceMode } from '@/lib/textReplace.ts'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useEditingStore } from '@/stores/editingStore.ts'
import { matchKey, useTextMatchStore } from '@/stores/textMatchStore.ts'
import type { BundledFamily, Rgb, TextAnchor, TextMatchMode } from '@/types/protocol.ts'

const MODES: { id: TextMatchMode; label: string }[] = [
  { id: 'exact', label: 'Same text' },
  { id: 'pattern', label: 'Pattern' },
  { id: 'footerBand', label: 'Footer area' },
]

type ActionTab = 'replace' | 'style' | 'move' | 'delete'

const TABS: { id: ActionTab; label: string }[] = [
  { id: 'replace', label: 'Replace' },
  { id: 'style', label: 'Style' },
  { id: 'move', label: 'Move' },
  { id: 'delete', label: 'Delete' },
]

const SIZES = [6, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48]

const COLORS: { color: Rgb; label: string }[] = [
  { color: [0, 0, 0], label: 'Black' },
  { color: [0.4, 0.4, 0.4], label: 'Gray' },
  { color: [0.8, 0.1, 0.1], label: 'Red' },
  { color: [0.9, 0.5, 0], label: 'Orange' },
  { color: [0.1, 0.55, 0.2], label: 'Green' },
  { color: [0.1, 0.3, 0.8], label: 'Blue' },
  { color: [0.5, 0.2, 0.7], label: 'Purple' },
]

export function RemoveAcrossPages() {
  const active = useEditingStore((state) => state.active)
  const isNewText = Boolean(useEditingStore.getState().session()?.origin)
  const document = useDocumentStore((state) => state.document)
  const pages = document.phase === 'ready' ? document.pages : []
  const store = useTextMatchStore()
  const {
    source,
    mode,
    marginPt,
    includeRules,
    includeImages,
    pageRangeText,
    matches,
    selectedKeys,
    pickedBlocks,
    searching,
    replaceMode,
    findText,
    replaceText,
    matchCase,
    wholeWord,
    preserveCase,
    useRegex,
    anchor,
  } = store

  const [tab, setTab] = useState<ActionTab>('replace')
  const [deltaX, setDeltaX] = useState(0)
  const [deltaY, setDeltaY] = useState(0)
  const [reflowWidth, setReflowWidth] = useState('')

  const canStart = Boolean(active && !isNewText)
  const probe = store.probe
  const activeSession = useEditingStore.getState().session()
  const activeLine = activeSession && !activeSession.origin ? activeSession.line : null
  const activePageId = activeSession && !activeSession.origin ? activeSession.pageId : null
  const populateFromProbe = useTextMatchStore((state) => state.populateFromProbe)
  const currentMatchIndex = useTextMatchStore((state) => state.currentMatchIndex)

  // When Edit across pages is visible and a text box has multiple matches, automatically populate the match list and highlights.
  useEffect(() => {
    if (!canStart || !probe || probe.pageId !== activePageId || probe.line !== activeLine) return
    if (probe.matches.length > 1 && (!source || source.pageId !== probe.pageId || source.line !== probe.line)) {
      populateFromProbe()
    }
  }, [activeLine, activePageId, canStart, populateFromProbe, probe, source])

  if (!canStart && !source && pickedBlocks.length === 0) return null

  const pageNumber = (pageId: string) => {
    const index = pages.findIndex((page) => page.id === pageId)
    return index >= 0 ? index + 1 : '?'
  }

  const selectedSet = new Set(selectedKeys)
  const targets = store.activeTargets()
  const targetCount = targets.length
  const replaceOpts = store.replaceOptions()

  const toggleBtn = (enabled: boolean) =>
    `min-h-6 cursor-pointer rounded border px-1.5 text-[11px] font-bold ${enabled ? 'border-primary bg-primary text-white' : 'border-field-border bg-white text-ink-strong hover:bg-hover'}`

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

      {canStart && (
        <Button look="quiet" className="justify-start text-[12px]" onClick={() => void store.startRename()}>
          Inline rename (F2)
        </Button>
      )}

      {pickedBlocks.length > 0 && (
        <div className="flex items-center justify-between rounded border border-selection/40 bg-selection/10 px-2 py-1 text-[12px]">
          <span className="font-medium text-ink-strong">
            {pickedBlocks.length} Ctrl-selected box{pickedBlocks.length === 1 ? '' : 'es'}
          </span>
          <button type="button" className="cursor-pointer text-[11px] font-semibold text-primary hover:underline" onClick={store.clearPickedBlocks}>
            Clear
          </button>
        </div>
      )}

      {!source && pickedBlocks.length === 0 && (
        <Hint>Pick a mode to find across pages, Ctrl+click multiple text boxes, or press F2 to rename.</Hint>
      )}

      {source && (
        <div className="flex items-center gap-2 text-[12px]">
          <span className="font-medium text-ink-muted">Pages</span>
          <input
            type="text"
            placeholder="All (e.g. 2-29)"
            className="min-w-0 flex-1 rounded border border-field-border bg-white px-2 py-0.5 text-[12px]"
            aria-label="Page range"
            value={pageRangeText}
            onChange={(event) => store.setPageRangeText(event.target.value)}
          />
        </div>
      )}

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
              {matches.filter((m) => selectedSet.has(matchKey(m))).length} of {matches.length} checked
            </span>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-0.5 text-[11px] tabular-nums">
                <button type="button" className="cursor-pointer rounded px-1 hover:bg-hover" aria-label="Previous match" onClick={() => store.jumpToMatch(-1)}>
                  ←
                </button>
                <span className="text-ink-muted">
                  {currentMatchIndex + 1}/{matches.length}
                </span>
                <button type="button" className="cursor-pointer rounded px-1 hover:bg-hover" aria-label="Next match" onClick={() => store.jumpToMatch(1)}>
                  →
                </button>
              </div>
              <button type="button" className="cursor-pointer text-[11px] font-semibold text-primary hover:underline" onClick={store.selectAll}>
                All
              </button>
              <button type="button" className="cursor-pointer text-[11px] font-semibold text-primary hover:underline" onClick={store.selectNone}>
                None
              </button>
            </div>
          </div>

          <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded border border-separator bg-white p-1">
            {matches.map((match) => {
              const key = matchKey(match)
              const checked = selectedSet.has(key)
              const preview = tab === 'replace' ? buildReplacement(match.rawText ?? match.text, replaceOpts) : null
              const extras = [
                match.ruleCount > 0 ? `${match.ruleCount} line${match.ruleCount === 1 ? '' : 's'}` : '',
                match.imageCount > 0 ? `${match.imageCount} image${match.imageCount === 1 ? '' : 's'}` : '',
              ].filter(Boolean)
              return (
                <div key={key} className="flex items-start gap-1.5 rounded px-1.5 py-1 text-[12px] hover:bg-hover">
                  <input type="checkbox" className="mt-0.5" checked={checked} onChange={() => store.toggle(key)} />
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold text-ink-strong">Page {pageNumber(match.pageId)}</span>
                    {extras.length > 0 && <span className="ml-1.5 text-[11px] text-ink-muted">+{extras.join(', ')}</span>}
                    <span className="block truncate text-[11px] text-ink-muted">{match.text}</span>
                    {preview?.changed && (
                      <span className="block truncate text-[11px] font-medium text-primary">→ {preview.text}</span>
                    )}
                  </span>
                  {preview?.changed && checked && (
                    <button
                      type="button"
                      className="cursor-pointer rounded px-1 py-0.5 text-[10px] font-semibold text-primary hover:bg-primary/10"
                      title="Replace only this match"
                      onClick={() => void store.applyReplace(key)}
                    >
                      Fix
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}

      {targetCount > 0 && (
        <div className="flex flex-col gap-2 rounded border border-separator bg-white/70 p-2">
          <div className="grid grid-cols-4 gap-1" role="tablist" aria-label="Bulk text actions">
            {TABS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={tab === entry.id}
                className={`min-h-6 cursor-pointer rounded border text-[11px] font-semibold ${tab === entry.id ? 'border-primary bg-primary text-white' : 'border-field-border bg-white text-ink-strong hover:bg-hover'}`}
                onClick={() => setTab(entry.id)}
              >
                {entry.label}
              </button>
            ))}
          </div>

          {tab === 'replace' && (
            <div className="flex flex-col gap-1.5">
              <Select
                compact
                aria-label="Replace mode"
                value={replaceMode}
                onChange={(event) => store.setReplaceOptions({ mode: event.target.value as UiReplaceMode })}
              >
                <option value="full">Replace entire text</option>
                <option value="substring">Find &amp; replace (VS Code)</option>
                <option value="pattern">Pattern template (#)</option>
              </Select>

              {replaceMode === 'substring' && (
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    placeholder="Find"
                    className="min-w-0 flex-1 rounded border border-field-border bg-white px-2 py-1 text-[12px]"
                    aria-label="Find text"
                    value={findText}
                    onChange={(event) => store.setReplaceOptions({ find: event.target.value })}
                  />
                  <button type="button" title="Match Case" className={toggleBtn(matchCase)} onClick={() => store.setReplaceOptions({ matchCase: !matchCase })}>
                    Aa
                  </button>
                  <button type="button" title="Match Whole Word" className={toggleBtn(wholeWord)} onClick={() => store.setReplaceOptions({ wholeWord: !wholeWord })}>
                    ab
                  </button>
                  <button type="button" title="Use Regular Expression" className={toggleBtn(useRegex)} onClick={() => store.setReplaceOptions({ useRegex: !useRegex })}>
                    .*
                  </button>
                </div>
              )}

              <div className="flex items-center gap-1">
                <input
                  type="text"
                  placeholder={replaceMode === 'pattern' ? 'e.g. # / #' : 'Replace with'}
                  className="min-w-0 flex-1 rounded border border-field-border bg-white px-2 py-1 text-[12px]"
                  aria-label="Replace with"
                  value={replaceText}
                  onChange={(event) => store.setReplaceOptions({ replaceWith: event.target.value })}
                />
                {replaceMode === 'substring' && (
                  <button type="button" title="Preserve Case" className={toggleBtn(preserveCase)} onClick={() => store.setReplaceOptions({ preserveCase: !preserveCase })}>
                    AB
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 text-[11px]">
                <span className="font-medium text-ink-muted">Anchor</span>
                <Select
                  compact
                  className="flex-1"
                  aria-label="Alignment anchor"
                  value={anchor}
                  onChange={(event) => store.setAnchor(event.target.value as TextAnchor)}
                >
                  <option value="auto">Auto (edge-aware)</option>
                  <option value="left">Keep left edge</option>
                  <option value="center">Keep center</option>
                  <option value="right">Keep right edge</option>
                </Select>
              </div>

              <Button look="primary" onClick={() => void store.applyReplace()}>
                Apply replace to {targetCount}
              </Button>
            </div>
          )}

          {tab === 'style' && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <Select
                  compact
                  className="flex-1"
                  aria-label="Bulk font family"
                  defaultValue=""
                  onChange={(event) => {
                    if (!event.target.value) return
                    void store.applyStyle({ font: { kind: 'bundled', family: event.target.value as BundledFamily } })
                    event.target.value = ''
                  }}
                >
                  <option value="">Font (Mixed)</option>
                  <option value="sans">Sans</option>
                  <option value="serif">Serif</option>
                  <option value="mono">Mono</option>
                </Select>
                <Select
                  compact
                  className="w-[82px]"
                  aria-label="Bulk font size"
                  defaultValue=""
                  onChange={(event) => {
                    if (!event.target.value) return
                    void store.applyStyle({ size: Number(event.target.value) })
                    event.target.value = ''
                  }}
                >
                  <option value="">Size</option>
                  {SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size} pt
                    </option>
                  ))}
                </Select>
              </div>

              <div className="flex items-center gap-1.5">
                <Button look="default" className="flex-1 text-[12px]" onClick={() => void store.applyStyle({ bold: true })}>
                  Bold
                </Button>
                <Button look="default" className="flex-1 text-[12px]" onClick={() => void store.applyStyle({ bold: false })}>
                  Regular
                </Button>
                <Button look="default" className="flex-1 text-[12px]" onClick={() => void store.applyStyle({ italic: true })}>
                  Italic
                </Button>
              </div>

              <div className="flex items-center gap-1.5" role="group" aria-label="Bulk text color">
                {COLORS.map(({ color, label }) => (
                  <Swatch
                    key={label}
                    color={`rgb(${color.map((part) => Math.round(part * 255)).join(' ')})`}
                    chosen={false}
                    aria-label={`Color ${label}`}
                    onClick={() => void store.applyStyle({ color })}
                  />
                ))}
              </div>
              <Hint>Changing one property leaves every other property intact on all {targetCount} items.</Hint>
            </div>
          )}

          {tab === 'move' && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5 text-[12px]">
                <label className="flex flex-1 items-center gap-1">
                  <span className="text-ink-muted">ΔX</span>
                  <input
                    type="number"
                    className="w-full rounded border border-field-border bg-white px-1.5 py-0.5 text-[12px]"
                    value={deltaX}
                    onChange={(event) => setDeltaX(Number(event.target.value) || 0)}
                  />
                </label>
                <label className="flex flex-1 items-center gap-1">
                  <span className="text-ink-muted">ΔY</span>
                  <input
                    type="number"
                    className="w-full rounded border border-field-border bg-white px-1.5 py-0.5 text-[12px]"
                    value={deltaY}
                    onChange={(event) => setDeltaY(Number(event.target.value) || 0)}
                  />
                </label>
                <Button onClick={() => void store.applyOffset(deltaX, deltaY)}>Move</Button>
              </div>

              <div className="grid grid-cols-4 gap-1">
                <Button look="quiet" className="text-[11px]" onClick={() => void store.applyOffset(-1, 0)}>←1</Button>
                <Button look="quiet" className="text-[11px]" onClick={() => void store.applyOffset(1, 0)}>→1</Button>
                <Button look="quiet" className="text-[11px]" onClick={() => void store.applyOffset(0, -1)}>↑1</Button>
                <Button look="quiet" className="text-[11px]" onClick={() => void store.applyOffset(0, 1)}>↓1</Button>
              </div>

              <div className="flex items-center gap-1.5 text-[12px]">
                <input
                  type="number"
                  min={8}
                  placeholder="Reflow width (pt)"
                  className="min-w-0 flex-1 rounded border border-field-border bg-white px-2 py-0.5 text-[12px]"
                  value={reflowWidth}
                  onChange={(event) => setReflowWidth(event.target.value)}
                />
                <Button onClick={() => void store.applyWidth(Number(reflowWidth))}>Set width</Button>
              </div>
            </div>
          )}

          {tab === 'delete' && (
            <div className="flex items-center gap-2">
              <Button look="danger" className="flex-1" onClick={() => void store.deleteSelected()}>
                Delete {targetCount} {targetCount === 1 ? 'match' : 'matches'}
              </Button>
              <Button look="quiet" onClick={store.clear}>
                Cancel
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
