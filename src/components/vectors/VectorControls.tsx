import { useEffect, useRef, type ChangeEvent } from 'react'
import { Button } from '@/components/ui/Button.tsx'
import { Select } from '@/components/ui/Field.tsx'
import { Swatch } from '@/components/ui/Swatch.tsx'
import { useDocumentStore } from '@/stores/documentStore.ts'
import { useVectorsStore } from '@/stores/vectorsStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import type { Rgb } from '@/types/protocol.ts'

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

export function VectorControls() {
  const tool = useWorkspaceStore((state) => state.tool)
  const document = useDocumentStore((state) => state.document)
  const vectors = useVectorsStore()
  const loadMatching = useVectorsStore((state) => state.loadMatching)
  const { selected, matching, allMatchingSelected, selectMode, notice } = vectors
  const insertPicker = useRef<HTMLInputElement>(null)
  const replacePicker = useRef<HTMLInputElement>(null)

  const singleKey = selected && selected.indices.length === 1 ? `${selected.pageId}:${selected.indices[0]}` : null
  useEffect(() => {
    if (tool === 'shapes' && singleKey) void loadMatching()
  }, [loadMatching, singleKey, tool])

  if (tool !== 'shapes') return null

  const shapes = vectors.selectedShapes()
  const first = shapes[0] ?? null
  const matchCount = matching.length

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
      // clipboard permission may be unavailable; still offer download below
    }
    const blob = new Blob([svg], { type: 'image/svg+xml' })
    const url = URL.createObjectURL(blob)
    const link = window.document.createElement('a')
    link.href = url
    link.download = 'shapes.svg'
    link.click()
    URL.revokeObjectURL(url)
  }

  const dashValue = first && first.dash.length > 0 ? (first.dash[0] <= 2 ? 'dotted' : 'dashed') : 'solid'

  return (
    <div className="flex min-h-10 flex-wrap items-center gap-2" role="group" aria-label="Shapes">
      <div className="flex items-center gap-1" role="group" aria-label="Selection mode">
        <button
          type="button"
          className={`min-h-7 cursor-pointer rounded border px-2 text-[12px] font-semibold ${selectMode === 'group' ? 'border-primary bg-primary text-white' : 'border-field-border bg-white text-ink-strong hover:bg-hover'}`}
          onClick={() => vectors.setSelectMode('group')}
        >
          Group
        </button>
        <button
          type="button"
          className={`min-h-7 cursor-pointer rounded border px-2 text-[12px] font-semibold ${selectMode === 'individual' ? 'border-primary bg-primary text-white' : 'border-field-border bg-white text-ink-strong hover:bg-hover'}`}
          onClick={() => vectors.setSelectMode('individual')}
        >
          Single
        </button>
      </div>

      {!selected && (
        <>
          <Button onClick={() => insertPicker.current?.click()}>Insert SVG</Button>
          <span className="text-[12px] text-ink-muted">Click to select • Shift+click or drag to multi-select</span>
          <input ref={insertPicker} type="file" accept=".svg,image/svg+xml" hidden onChange={(e) => void onInsertSvg(e)} />
        </>
      )}

      {selected && allMatchingSelected && matchCount > 1 && (
        <>
          <span className="text-[13px] text-ink-muted">{matchCount} matching shapes selected</span>
          <Button look="danger" onClick={() => void vectors.removeSelected()}>
            Delete all {matchCount}
          </Button>
          <Button onClick={() => vectors.selectSingle()}>Keep only this</Button>
        </>
      )}

      {selected && !allMatchingSelected && first && (
        <>
          <div className="flex items-center gap-1" role="group" aria-label="Stroke color">
            <span className="text-[11px] font-semibold text-ink-muted">Stroke</span>
            <button
              type="button"
              className={`size-5 cursor-pointer rounded-full border border-field-border bg-white text-[10px] leading-none text-negative ${first.strokeColor === null ? 'ring-2 ring-selection' : ''}`}
              title="No stroke"
              onClick={() => void vectors.restyleSelected({ strokeColor: null })}
            >
              ×
            </button>
            {PALETTE.map(({ color, label }) => (
              <Swatch
                key={`s-${label}`}
                color={cssRgb(color)}
                chosen={sameRgb(first.strokeColor, color)}
                aria-label={`Stroke ${label}`}
                onClick={() => void vectors.restyleSelected({ strokeColor: color })}
              />
            ))}
          </div>

          <div className="flex items-center gap-1" role="group" aria-label="Fill color">
            <span className="text-[11px] font-semibold text-ink-muted">Fill</span>
            <button
              type="button"
              className={`size-5 cursor-pointer rounded-full border border-field-border bg-white text-[10px] leading-none text-negative ${first.fillColor === null ? 'ring-2 ring-selection' : ''}`}
              title="No fill"
              onClick={() => void vectors.restyleSelected({ fillColor: null })}
            >
              ×
            </button>
            {PALETTE.map(({ color, label }) => (
              <Swatch
                key={`f-${label}`}
                color={cssRgb(color)}
                chosen={sameRgb(first.fillColor, color)}
                aria-label={`Fill ${label}`}
                onClick={() => void vectors.restyleSelected({ fillColor: color })}
              />
            ))}
          </div>

          <Select
            compact
            aria-label="Stroke width"
            value={WIDTHS.includes(Math.round(first.lineWidth * 2) / 2) ? Math.round(first.lineWidth * 2) / 2 : 1}
            onChange={(e) => void vectors.restyleSelected({ lineWidth: Number(e.target.value) })}
          >
            {WIDTHS.map((width) => (
              <option key={width} value={width}>
                {width} pt
              </option>
            ))}
          </Select>

          <Select
            compact
            aria-label="Dash style"
            value={dashValue}
            onChange={(e) => {
              const mode = e.target.value
              const dash = mode === 'dashed' ? [6, 4] : mode === 'dotted' ? [1.5, 3] : []
              void vectors.restyleSelected({ dash })
            }}
          >
            <option value="solid">Solid</option>
            <option value="dashed">Dashed</option>
            <option value="dotted">Dotted</option>
          </Select>

          {selected.indices.length > 1 && <Button onClick={() => vectors.groupSelected()}>Group</Button>}
          {selected.indices.length > 1 && <Button onClick={() => vectors.ungroupSelected()}>Ungroup</Button>}

          <Button look="quiet" onClick={() => void vectors.reorderSelected('front')}>
            Front
          </Button>
          <Button look="quiet" onClick={() => void vectors.reorderSelected('back')}>
            Back
          </Button>

          {selected.indices.length === 1 && matchCount > 1 && (
            <Button onClick={() => void vectors.selectAllMatching()}>Match ({matchCount})</Button>
          )}

          <Button onClick={() => void onExportSvg()}>Export SVG</Button>
          <Button onClick={() => replacePicker.current?.click()}>Replace SVG</Button>
          <Button look="danger" onClick={() => void vectors.removeSelected()}>
            Delete{selected.indices.length > 1 ? ` (${selected.indices.length})` : ''}
          </Button>
          <input ref={replacePicker} type="file" accept=".svg,image/svg+xml" hidden onChange={(e) => void onReplaceSvg(e)} />
        </>
      )}

      {notice && (
        <span className="text-[13px] text-negative" role="status">
          {notice}
        </span>
      )}
    </div>
  )
}
