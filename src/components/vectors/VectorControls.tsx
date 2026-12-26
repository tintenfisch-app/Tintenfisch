import { useRef, type ChangeEvent } from 'react'
import { Button } from '@/components/ui/Button.tsx'
import { Select } from '@/components/ui/Field.tsx'
import { Swatch } from '@/components/ui/Swatch.tsx'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useObjectSelectionStore } from '@/stores/objectSelectionStore.ts'
import { useThemesStore } from '@/stores/themesStore.ts'
import { useVectorsStore, vectorMatchKey } from '@/stores/vectorsStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import type { Rgb, VectorMatchScope, VectorMatchStrictness, VectorShape } from '@/types/protocol.ts'

const PALETTE: { color: Rgb; label: string }[] = [
  { color: [0, 0, 0], label: 'Black' },
  { color: [0.45, 0.45, 0.45], label: 'Gray' },
  { color: [0.85, 0.15, 0.15], label: 'Red' },
  { color: [0.15, 0.4, 0.9], label: 'Blue' },
  { color: [0.1, 0.6, 0.25], label: 'Green' },
  { color: [0.95, 0.6, 0], label: 'Orange' },
]

const WIDTHS = [0.5, 1, 1.5, 2, 3, 4, 6, 8]

const cssRgb = ([r, g, b]: Rgb) => `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`
const sameRgb = (a: Rgb | null, b: Rgb) => a !== null && a.every((part, i) => Math.abs(part - b[i]) < 0.03)

function sharedColor(shapes: readonly VectorShape[], pick: (shape: VectorShape) => Rgb | null): Rgb | null | 'mixed' {
  if (shapes.length === 0) return null
  const first = pick(shapes[0])
  for (let i = 1; i < shapes.length; i++) {
    const current = pick(shapes[i])
    if (first === null && current === null) continue
    if (first === null || current === null || !sameRgb(first, current)) return 'mixed'
  }
  return first
}

function sharedWidth(shapes: readonly VectorShape[]): number | 'mixed' {
  if (shapes.length === 0) return 1
  const round = (v: number) => Math.round(v * 2) / 2
  const first = round(shapes[0].lineWidth)
  for (let i = 1; i < shapes.length; i++) {
    if (round(shapes[i].lineWidth) !== first) return 'mixed'
  }
  return WIDTHS.includes(first) ? first : 'mixed'
}

function sharedDash(shapes: readonly VectorShape[]): 'solid' | 'dashed' | 'dotted' | 'mixed' {
  if (shapes.length === 0) return 'solid'
  const classify = (shape: VectorShape): 'solid' | 'dashed' | 'dotted' =>
    shape.dash.length > 0 ? (shape.dash[0] <= 2 ? 'dotted' : 'dashed') : 'solid'
  const first = classify(shapes[0])
  for (let i = 1; i < shapes.length; i++) {
    if (classify(shapes[i]) !== first) return 'mixed'
  }
  return first
}

export function VectorControls() {
  const tool = useWorkspaceStore((state) => state.tool)
  const document = useDocumentStore((state) => state.document)
  const vectors = useVectorsStore()
  const activePalette = useThemesStore((state) => state.state?.defaultTheme?.palette ?? null)
  const paletteSwatches = activePalette
    ? [
        ...PALETTE,
        { color: activePalette.primary, label: 'Theme primary' },
        { color: activePalette.secondary, label: 'Theme secondary' },
        { color: activePalette.accent, label: 'Theme accent' },
      ]
    : PALETTE
  const { selectMode, matchQuery, matches, checkedMatchKeys, searchingMatches, notice } = vectors
  const insertPicker = useRef<HTMLInputElement>(null)
  const replacePicker = useRef<HTMLInputElement>(null)

  const hasMixed = useObjectSelectionStore((state) => state.hasMixedSelection())
  if (tool !== 'shapes' || hasMixed) return null

  const pages = document.phase === 'ready' ? document.pages : []
  const pageNumber = (pageId: string) => {
    const index = pages.findIndex((page) => page.id === pageId)
    return index >= 0 ? index + 1 : '?'
  }

  const shapes = vectors.selectedShapes()
  const totalSelected = vectors.selectedCount()
  const selectedPages = vectors.selectedPageCount()
  const hasStroked = shapes.some((shape) => shape.paint === 'stroke' || shape.paint === 'fillStroke')
  const hasFilled = shapes.some((shape) => shape.paint === 'fill' || shape.paint === 'fillStroke')
  const strokedShapes = shapes.filter((shape) => shape.paint === 'stroke' || shape.paint === 'fillStroke')
  const filledShapes = shapes.filter((shape) => shape.paint === 'fill' || shape.paint === 'fillStroke')

  const strokeVal = sharedColor(strokedShapes, (s) => s.strokeColor)
  const fillVal = sharedColor(filledShapes, (s) => s.fillColor)
  const widthVal = sharedWidth(strokedShapes)
  const dashVal = sharedDash(strokedShapes)

  const checkedSet = new Set(checkedMatchKeys)
  const checkedCount = matches.filter((match) => checkedSet.has(vectorMatchKey(match))).length

  async function onInsertSvg(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || document.phase !== 'ready' || document.pages.length === 0) return
    const page = document.pages[0]
    await vectors.insertSvg(page.id, await file.text(), page.width / 2, page.height / 2)
  }

  async function onReplaceSvg(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    await vectors.replaceSelectedWithSvg(await file.text())
  }

  async function onExportSvg() {
    const svg = await vectors.exportSelectedSvg()
    if (!svg) return
    try {
      await navigator.clipboard.writeText(svg)
    } catch {
      // clipboard permission may be unavailable; download still succeeds
    }
    const blob = new Blob([svg], { type: 'image/svg+xml' })
    const url = URL.createObjectURL(blob)
    const link = window.document.createElement('a')
    link.href = url
    link.download = 'shapes.svg'
    link.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="relative flex min-h-10 flex-wrap items-center gap-2" role="group" aria-label="Shapes">
      <div className="flex items-center gap-1" role="group" aria-label="Selection mode">
        <button
          type="button"
          className={`min-h-7 cursor-pointer rounded border px-2 text-[12px] font-semibold ${selectMode === 'individual' ? 'border-primary bg-primary text-white' : 'border-field-border bg-white text-ink-strong hover:bg-hover'}`}
          onClick={() => vectors.setSelectMode('individual')}
        >
          Single
        </button>
        <button
          type="button"
          className={`min-h-7 cursor-pointer rounded border px-2 text-[12px] font-semibold ${selectMode === 'group' ? 'border-primary bg-primary text-white' : 'border-field-border bg-white text-ink-strong hover:bg-hover'}`}
          onClick={() => vectors.setSelectMode('group')}
        >
          Group
        </button>
      </div>

      {totalSelected === 0 && (
        <>
          <Button onClick={() => insertPicker.current?.click()}>Insert SVG</Button>
          <span className="text-[12px] text-ink-muted">Ctrl+click multi-select • Drag L→R window, R→L crossing</span>
          <input ref={insertPicker} type="file" accept=".svg,image/svg+xml" hidden onChange={(e) => void onInsertSvg(e)} />
        </>
      )}

      {totalSelected > 0 && (
        <>
          <span className="text-[12px] font-semibold text-ink-muted">
            {totalSelected} shape{totalSelected === 1 ? '' : 's'}
            {selectedPages > 1 ? ` on ${selectedPages} pages` : ''}
          </span>

          {hasStroked && (
            <div className="flex items-center gap-1" role="group" aria-label="Stroke color">
              <span className="text-[11px] font-semibold text-ink-muted">
                Stroke{strokeVal === 'mixed' ? ' (Mixed)' : ''}
              </span>
              {paletteSwatches.map(({ color, label }) => (
                <Swatch
                  key={`s-${label}`}
                  color={cssRgb(color)}
                  chosen={strokeVal !== 'mixed' && sameRgb(strokeVal, color)}
                  aria-label={`Stroke ${label}`}
                  onClick={() => void vectors.restyleSelected({ strokeColor: color })}
                />
              ))}
            </div>
          )}

          {hasFilled && (
            <div className="flex items-center gap-1" role="group" aria-label="Fill color">
              <span className="text-[11px] font-semibold text-ink-muted">
                Fill{fillVal === 'mixed' ? ' (Mixed)' : ''}
              </span>
              {paletteSwatches.map(({ color, label }) => (
                <Swatch
                  key={`f-${label}`}
                  color={cssRgb(color)}
                  chosen={fillVal !== 'mixed' && sameRgb(fillVal, color)}
                  aria-label={`Fill ${label}`}
                  onClick={() => void vectors.restyleSelected({ fillColor: color })}
                />
              ))}
            </div>
          )}

          {hasStroked && (
            <>
              <Select
                compact
                aria-label="Stroke width"
                value={widthVal === 'mixed' ? '' : widthVal}
                onChange={(e) => {
                  if (e.target.value) void vectors.restyleSelected({ lineWidth: Number(e.target.value) })
                }}
              >
                {widthVal === 'mixed' && <option value="">Mixed pt</option>}
                {WIDTHS.map((width) => (
                  <option key={width} value={width}>
                    {width} pt
                  </option>
                ))}
              </Select>

              <Select
                compact
                aria-label="Dash style"
                value={dashVal === 'mixed' ? '' : dashVal}
                onChange={(e) => {
                  const mode = e.target.value
                  if (!mode) return
                  const dash = mode === 'dashed' ? [6, 4] : mode === 'dotted' ? [1.5, 3] : []
                  void vectors.restyleSelected({ dash })
                }}
              >
                {dashVal === 'mixed' && <option value="">Mixed</option>}
                <option value="solid">Solid</option>
                <option value="dashed">Dashed</option>
                <option value="dotted">Dotted</option>
              </Select>
            </>
          )}

          <Button onClick={() => void vectors.openFindMatching('samePosition')}>Same position</Button>
          <Button onClick={() => void vectors.openFindMatching('anywhere')}>Find anywhere</Button>

          {totalSelected > 1 && selectedPages === 1 && <Button onClick={() => vectors.groupSelected()}>Group</Button>}
          {totalSelected > 1 && selectedPages === 1 && <Button onClick={() => vectors.ungroupSelected()}>Ungroup</Button>}

          {selectedPages === 1 && (
            <>
              <Button look="quiet" onClick={() => void vectors.reorderSelected('front')}>
                Front
              </Button>
              <Button look="quiet" onClick={() => void vectors.reorderSelected('back')}>
                Back
              </Button>
              <Button onClick={() => void onExportSvg()}>Export SVG</Button>
              <Button onClick={() => replacePicker.current?.click()}>Replace SVG</Button>
              <input ref={replacePicker} type="file" accept=".svg,image/svg+xml" hidden onChange={(e) => void onReplaceSvg(e)} />
            </>
          )}

          <Button look="danger" onClick={() => void vectors.removeSelected()}>
            Delete{totalSelected > 1 ? ` (${totalSelected})` : ''}
          </Button>
        </>
      )}

      {notice && (
        <span className="text-[13px] text-negative" role="status">
          {notice}
        </span>
      )}

      {matchQuery && (
        <div
          className="absolute top-full right-0 z-20 mt-2 flex w-[340px] flex-col gap-2 rounded-lg border border-separator bg-surface p-3 shadow-float"
          role="dialog"
          aria-label="Find matching shapes"
        >
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-bold text-ink-strong">Find matching shapes</span>
            <button
              type="button"
              className="cursor-pointer text-[12px] text-ink-muted hover:text-ink-strong"
              onClick={vectors.closeMatchPopover}
            >
              Close
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1" role="group" aria-label="Search scope">
            {(
              [
                ['samePosition', 'Same position'],
                ['anywhere', 'Anywhere in PDF'],
              ] as [VectorMatchScope, string][]
            ).map(([scope, label]) => (
              <button
                key={scope}
                type="button"
                className={`min-h-7 cursor-pointer rounded border px-2 text-[12px] font-semibold ${matchQuery.scope === scope ? 'border-primary bg-primary text-white' : 'border-field-border bg-white text-ink-strong hover:bg-hover'}`}
                onClick={() => void vectors.updateMatchQuery({ scope })}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 text-[12px]">
            <span className="w-20 font-medium text-ink-muted">Match by</span>
            <Select
              compact
              className="flex-1"
              aria-label="Match strictness"
              value={matchQuery.strictness}
              onChange={(e) => void vectors.updateMatchQuery({ strictness: e.target.value as VectorMatchStrictness })}
            >
              <option value="exact">Exact (shape, size & style)</option>
              <option value="sameShapeSize">Same shape & size</option>
              <option value="scaledShape">Shape only (any size)</option>
            </Select>
          </div>

          {matchQuery.scope === 'samePosition' && (
            <div className="flex items-center gap-2 text-[12px]">
              <span className="w-20 font-medium text-ink-muted">Tolerance</span>
              <input
                type="number"
                min={0.5}
                max={40}
                step={0.5}
                className="w-20 rounded border border-field-border bg-white px-2 py-1 text-[12px]"
                aria-label="Position tolerance"
                value={matchQuery.positionTolerance}
                onChange={(e) => void vectors.updateMatchQuery({ positionTolerance: Math.max(0.5, Number(e.target.value) || 4) })}
              />
              <span className="text-ink-muted">pt from nearest edge</span>
            </div>
          )}

          <div className="flex items-center gap-2 text-[12px]">
            <span className="w-20 font-medium text-ink-muted">Pages</span>
            <input
              type="text"
              placeholder="All (or e.g. 2-29)"
              className="flex-1 rounded border border-field-border bg-white px-2 py-1 text-[12px]"
              aria-label="Page range"
              value={matchQuery.pageRangeText}
              onChange={(e) => void vectors.updateMatchQuery({ pageRangeText: e.target.value })}
            />
          </div>

          {searchingMatches && <span className="text-[12px] text-ink-muted">Scanning pages…</span>}

          {!searchingMatches && matches.length === 0 && (
            <span className="text-[12px] text-ink-muted">No matching shapes found.</span>
          )}

          {!searchingMatches && matches.length > 0 && (
            <>
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-ink-strong">
                  {checkedCount} of {matches.length} match{matches.length === 1 ? '' : 'es'} checked
                </span>
                <div className="flex items-center gap-2">
                  <button type="button" className="cursor-pointer text-[11px] font-semibold text-primary hover:underline" onClick={vectors.checkAllMatches}>
                    All
                  </button>
                  <button type="button" className="cursor-pointer text-[11px] font-semibold text-primary hover:underline" onClick={vectors.checkNoMatches}>
                    None
                  </button>
                </div>
              </div>

              <div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded border border-separator bg-white p-1">
                {matches.map((match) => {
                  const key = vectorMatchKey(match)
                  const checked = checkedSet.has(key)
                  return (
                    <label key={key} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[12px] hover:bg-hover">
                      <input type="checkbox" checked={checked} onChange={() => vectors.toggleMatchKey(key)} />
                      <span className="font-semibold text-ink-strong">Page {pageNumber(match.pageId)}</span>
                      <span className="text-[11px] text-ink-muted">
                        {match.indices.length} shape{match.indices.length === 1 ? '' : 's'}
                      </span>
                    </label>
                  )
                })}
              </div>

              <div className="flex items-center gap-2">
                <Button className="flex-1" disabled={checkedCount === 0} onClick={vectors.addCheckedMatchesToSelection}>
                  Add to selection
                </Button>
                <Button look="danger" disabled={checkedCount === 0} onClick={() => void vectors.deleteCheckedMatches()}>
                  Delete ({checkedCount})
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
