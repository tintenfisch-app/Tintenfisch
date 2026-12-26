import { useRef, useState, type ChangeEvent } from 'react'
import { PICTURE_TYPES } from '@/components/images/ImageLayer.tsx'
import { Button } from '@/components/ui/Button.tsx'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { prepareImportedImage } from '@/services/imageCompressor.ts'
import { objectGroupKey, useObjectSelectionStore } from '@/stores/objectSelectionStore.ts'
import { useTextMatchStore } from '@/stores/textMatchStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import type { Rgb, VectorMatchStrictness } from '@/types/protocol.ts'

type QuickTab = 'text' | 'images' | 'shapes' | 'move' | null

const QUICK_COLORS: { color: Rgb; label: string }[] = [
  { color: [0, 0, 0], label: 'Black' },
  { color: [0.8, 0.1, 0.1], label: 'Red' },
  { color: [0.1, 0.3, 0.8], label: 'Blue' },
  { color: [0.1, 0.55, 0.2], label: 'Green' },
]

const TEXT_SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 24]
const STROKE_WIDTHS = [0.5, 1, 1.5, 2, 3]

export function MixedSelectionControls() {
  const tool = useWorkspaceStore((state) => state.tool)
  const document = useDocumentStore((state) => state.document)
  const pages = document.phase === 'ready' ? document.pages : []

  const store = useObjectSelectionStore()
  const { filters, matchQuery, matches, checkedKeys, searchingMatches, notice } = store
  const imgCount = useImagesStore((state) => state.selectedCount())
  const focusedImage = useImagesStore((state) => state.focused)
  const txtCount = useTextMatchStore((state) => state.pickedBlocks.length)
  const vecCount = useVectorsStore((state) => state.selectedCount())
  const total = imgCount + txtCount + vecCount
  const kinds = (imgCount > 0 ? 1 : 0) + (txtCount > 0 ? 1 : 0) + (vecCount > 0 ? 1 : 0)

  const [tab, setTab] = useState<QuickTab>(null)
  const [dx, setDx] = useState(0)
  const [dy, setDy] = useState(0)
  const picker = useRef<HTMLInputElement>(null)

  const show = tool === 'objects' || kinds >= 2 || matchQuery !== null
  if (!show) return null

  const pageNumber = (pageId: string) => {
    const idx = pages.findIndex((p) => p.id === pageId)
    return idx >= 0 ? idx + 1 : '?'
  }

  const summary = [
    imgCount > 0 ? `${imgCount} image${imgCount === 1 ? '' : 's'}` : '',
    txtCount > 0 ? `${txtCount} text` : '',
    vecCount > 0 ? `${vecCount} shape${vecCount === 1 ? '' : 's'}` : '',
  ]
    .filter(Boolean)
    .join(' · ')

  const filterBtn = (on: boolean) =>
    `cursor-pointer rounded border px-1.5 py-0.5 text-[11px] font-semibold ${on ? 'border-primary bg-primary text-white' : 'border-field-border bg-white text-ink-muted hover:bg-hover'}`

  const tabBtn = (active: boolean) =>
    `cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold ${active ? 'bg-primary text-white' : 'text-ink-strong hover:bg-hover'}`

  async function pickedReplacement(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) {
      const prepared = await prepareImportedImage(file)
      await useImagesStore.getState().replaceSelected(prepared.pdfBytes)
    }
  }

  const checkedSet = new Set(checkedKeys)

  return (
    <div className="relative flex flex-col gap-1" role="group" aria-label="Object selection">
      <div className="flex min-h-10 flex-wrap items-center gap-2">
        {tool === 'objects' && (
          <div className="flex items-center gap-1" role="group" aria-label="Selection filters">
            <button type="button" className={filterBtn(filters.text)} onClick={() => store.toggleFilter('text')}>
              Text
            </button>
            <button type="button" className={filterBtn(filters.images)} onClick={() => store.toggleFilter('images')}>
              Images
            </button>
            <button type="button" className={filterBtn(filters.shapes)} onClick={() => store.toggleFilter('shapes')}>
              Shapes
            </button>
          </div>
        )}

        {total === 0 && tool === 'objects' && (
          <span className="text-[12px] text-ink-muted">Click, Ctrl+click, or drag to select across objects</span>
        )}

        {total > 0 && (
          <>
            {tool === 'objects' && <span className="h-4 w-px bg-separator" />}
            <span className="text-[12px] font-semibold text-ink-strong tabular-nums">{summary}</span>

            <span className="h-4 w-px bg-separator" />
            <button type="button" className={tabBtn(tab === 'move')} onClick={() => setTab(tab === 'move' ? null : 'move')}>
              Move
            </button>
            {txtCount > 0 && (
              <button type="button" className={tabBtn(tab === 'text')} onClick={() => setTab(tab === 'text' ? null : 'text')}>
                Text
              </button>
            )}
            {imgCount > 0 && (
              <button type="button" className={tabBtn(tab === 'images')} onClick={() => setTab(tab === 'images' ? null : 'images')}>
                Images
              </button>
            )}
            {vecCount > 0 && (
              <button type="button" className={tabBtn(tab === 'shapes')} onClick={() => setTab(tab === 'shapes' ? null : 'shapes')}>
                Shapes
              </button>
            )}

            <span className="h-4 w-px bg-separator" />
            <Button look="quiet" onClick={() => void store.openFindMatching('samePosition')}>
              Same position
            </Button>
            <Button look="quiet" onClick={() => void store.openFindMatching('anywhere')}>
              Find anywhere
            </Button>
            <Button look="danger" onClick={() => void store.deleteSelected()}>
              Delete {total}
            </Button>
            {focusedImage && (
              <Button look="quiet" onClick={() => void useImagesStore.getState().focus(null)}>
                Send back
              </Button>
            )}
            <Button look="quiet" onClick={() => store.clearAll()}>
              Clear
            </Button>
          </>
        )}

        {notice && <span className="text-[12px] text-negative">{notice}</span>}
      </div>

      {/* Expandable quick actions (common controls only) */}
      {total > 0 && tab === 'move' && (
        <div className="flex items-center gap-2 border-t border-separator pt-1.5 text-[12px]">
          <label className="flex items-center gap-1">
            <span className="text-ink-muted">ΔX</span>
            <input
              type="number"
              className="w-16 rounded border border-field-border bg-white px-1.5 py-0.5 text-[12px]"
              value={dx}
              onChange={(e) => setDx(Number(e.target.value) || 0)}
            />
          </label>
          <label className="flex items-center gap-1">
            <span className="text-ink-muted">ΔY</span>
            <input
              type="number"
              className="w-16 rounded border border-field-border bg-white px-1.5 py-0.5 text-[12px]"
              value={dy}
              onChange={(e) => setDy(Number(e.target.value) || 0)}
            />
          </label>
          <Button onClick={() => void store.moveSelected(dx, dy)}>Apply move</Button>
        </div>
      )}

      {total > 0 && tab === 'text' && txtCount > 0 && (
        <div className="flex items-center gap-2 border-t border-separator pt-1.5 text-[12px]">
          <button
            type="button"
            className="flex size-6 cursor-pointer items-center justify-center rounded border border-field-border bg-white font-bold hover:bg-hover"
            title="Bold selected text"
            onClick={() => void useTextMatchStore.getState().applyStyle({ bold: true })}
          >
            B
          </button>
          <button
            type="button"
            className="flex size-6 cursor-pointer items-center justify-center rounded border border-field-border bg-white italic hover:bg-hover"
            title="Italic selected text"
            onClick={() => void useTextMatchStore.getState().applyStyle({ italic: true })}
          >
            I
          </button>
          <select
            className="rounded border border-field-border bg-white px-1.5 py-0.5 text-[12px]"
            aria-label="Text size"
            defaultValue=""
            onChange={(e) => {
              if (!e.target.value) return
              void useTextMatchStore.getState().applyStyle({ size: Number(e.target.value) })
              e.target.value = ''
            }}
          >
            <option value="">Size</option>
            {TEXT_SIZES.map((s) => (
              <option key={s} value={s}>
                {s} pt
              </option>
            ))}
          </select>
          <div className="flex items-center gap-1">
            {QUICK_COLORS.map(({ color, label }) => (
              <button
                key={label}
                type="button"
                title={`Text ${label}`}
                className="size-4 cursor-pointer rounded-full border border-field-border"
                style={{ backgroundColor: `rgb(${color.map((p) => Math.round(p * 255)).join(' ')})` }}
                onClick={() => void useTextMatchStore.getState().applyStyle({ color })}
              />
            ))}
          </div>
        </div>
      )}

      {total > 0 && tab === 'images' && imgCount > 0 && (
        <div className="flex items-center gap-2 border-t border-separator pt-1.5 text-[12px]">
          <Button onClick={() => picker.current?.click()}>
            Replace {imgCount > 1 ? `all ${imgCount} images` : 'image'}
          </Button>
          <input ref={picker} type="file" accept={PICTURE_TYPES} hidden onChange={(e) => void pickedReplacement(e)} />
        </div>
      )}

      {total > 0 && tab === 'shapes' && vecCount > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-separator pt-1.5 text-[12px]">
          <span className="text-ink-muted">Stroke</span>
          <div className="flex items-center gap-1">
            {QUICK_COLORS.map(({ color, label }) => (
              <button
                key={`st-${label}`}
                type="button"
                title={`Stroke ${label}`}
                className="size-4 cursor-pointer rounded-full border border-field-border"
                style={{ backgroundColor: `rgb(${color.map((p) => Math.round(p * 255)).join(' ')})` }}
                onClick={() => void useVectorsStore.getState().restyleSelected({ strokeColor: color })}
              />
            ))}
          </div>
          <span className="h-3.5 w-px bg-separator" />
          <span className="text-ink-muted">Fill</span>
          <div className="flex items-center gap-1">
            {QUICK_COLORS.map(({ color, label }) => (
              <button
                key={`fl-${label}`}
                type="button"
                title={`Fill ${label}`}
                className="size-4 cursor-pointer rounded-full border border-field-border"
                style={{ backgroundColor: `rgb(${color.map((p) => Math.round(p * 255)).join(' ')})` }}
                onClick={() => void useVectorsStore.getState().restyleSelected({ fillColor: color })}
              />
            ))}
          </div>
          <span className="h-3.5 w-px bg-separator" />
          <select
            className="rounded border border-field-border bg-white px-1.5 py-0.5 text-[12px]"
            aria-label="Stroke width"
            defaultValue=""
            onChange={(e) => {
              if (!e.target.value) return
              void useVectorsStore.getState().restyleSelected({ lineWidth: Number(e.target.value) })
              e.target.value = ''
            }}
          >
            <option value="">Width</option>
            {STROKE_WIDTHS.map((w) => (
              <option key={w} value={w}>
                {w} pt
              </option>
            ))}
          </select>
        </div>
      )}

      {/* Phase 4 mixed cross-page template match popover */}
      {matchQuery && (
        <div
          className="absolute top-full right-0 z-30 mt-2 flex w-[340px] flex-col gap-2 rounded-md border border-separator bg-surface p-3 shadow-float"
          role="dialog"
          aria-label="Find matching object groups"
        >
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-ink-strong">Matching groups across pages</span>
            <button type="button" className="cursor-pointer text-[11px] text-ink-muted hover:text-ink-strong" onClick={() => store.closeMatchPopover()}>
              Close
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              className={filterBtn(matchQuery.scope === 'samePosition')}
              onClick={() => void store.updateMatchQuery({ scope: 'samePosition' })}
            >
              Same position
            </button>
            <button
              type="button"
              className={filterBtn(matchQuery.scope === 'anywhere')}
              onClick={() => void store.updateMatchQuery({ scope: 'anywhere' })}
            >
              Anywhere
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <label className="flex items-center gap-1">
              <span className="text-ink-muted">Tol ±</span>
              <input
                type="number"
                min={0.5}
                step={0.5}
                className="w-14 rounded border border-field-border bg-white px-1 py-0.5 text-[11px]"
                value={matchQuery.positionTolerance}
                onChange={(e) => void store.updateMatchQuery({ positionTolerance: Math.max(0.5, Number(e.target.value) || 4) })}
              />
              <span className="text-ink-muted">pt</span>
            </label>
            <div className="flex items-center gap-1">
              <button
                type="button"
                className={filterBtn(matchQuery.textMode === 'exact')}
                onClick={() => void store.updateMatchQuery({ textMode: 'exact' })}
              >
                Exact text
              </button>
              <button
                type="button"
                className={filterBtn(matchQuery.textMode === 'pattern')}
                onClick={() => void store.updateMatchQuery({ textMode: 'pattern' })}
              >
                Pattern #
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px]">
            <select
              className="flex-1 rounded border border-field-border bg-white px-1.5 py-0.5 text-[11px]"
              aria-label="Shape strictness"
              value={matchQuery.vectorStrictness}
              onChange={(e) => void store.updateMatchQuery({ vectorStrictness: e.target.value as VectorMatchStrictness })}
            >
              <option value="exact">Shapes: Exact</option>
              <option value="sameShapeSize">Shapes: Same shape &amp; size</option>
              <option value="scaledShape">Shapes: Scaled shape</option>
            </select>
            <input
              type="text"
              placeholder="Pages (e.g. 2-10)"
              className="w-28 rounded border border-field-border bg-white px-1.5 py-0.5 text-[11px]"
              aria-label="Page range"
              value={matchQuery.pageRangeText}
              onChange={(e) => void store.updateMatchQuery({ pageRangeText: e.target.value })}
            />
          </div>

          {searchingMatches ? (
            <span className="text-[12px] text-ink-muted">Scanning pages…</span>
          ) : matches.length === 0 ? (
            <span className="text-[12px] text-ink-muted">No matching groups found.</span>
          ) : (
            <>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-ink-muted tabular-nums">
                  {checkedKeys.length} of {matches.length} checked
                </span>
                <div className="flex items-center gap-2">
                  <button type="button" className="cursor-pointer font-semibold text-primary hover:underline" onClick={() => store.checkAllMatches()}>
                    All
                  </button>
                  <button type="button" className="cursor-pointer font-semibold text-primary hover:underline" onClick={() => store.checkNoMatches()}>
                    None
                  </button>
                </div>
              </div>
              <div className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded border border-separator bg-white p-1">
                {matches.map((group) => {
                  const key = objectGroupKey(group)
                  const desc = [
                    group.images.length > 0 ? `${group.images.length} img` : '',
                    group.textLines.length > 0 ? `${group.textLines.length} txt` : '',
                    group.vectors.length > 0 ? `${group.vectors.length} shp` : '',
                  ]
                    .filter(Boolean)
                    .join(', ')
                  return (
                    <label key={key} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[12px] hover:bg-hover">
                      <input type="checkbox" checked={checkedSet.has(key)} onChange={() => store.toggleMatchKey(key)} />
                      <span className="font-semibold text-ink-strong">Page {pageNumber(group.pageId)}</span>
                      <span className="text-[11px] text-ink-muted">{desc}</span>
                    </label>
                  )
                })}
              </div>
              <div className="flex items-center gap-2">
                <Button look="primary" className="flex-1" onClick={() => void store.addCheckedMatchesToSelection()}>
                  Add to selection
                </Button>
                <Button look="danger" onClick={() => void store.deleteCheckedMatches()}>
                  Delete
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
