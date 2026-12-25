import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { useEditingStore } from '@/stores/editingStore.ts'
import { useTextMatchStore } from '@/stores/textMatchStore.ts'
import type { Highlight, Rgb } from '@/types/protocol.ts'

const QUICK_COLORS: { color: Rgb; label: string }[] = [
  { color: [0, 0, 0], label: 'Black' },
  { color: [0.8, 0.1, 0.1], label: 'Red' },
  { color: [0.1, 0.3, 0.8], label: 'Blue' },
  { color: [0.1, 0.55, 0.2], label: 'Green' },
]

// Clear EditFrame's dashed outline and the Move paragraph handle (-top-3.5 = 14px) with extra breathing room.
const GAP_ABOVE_PX = 22
const GAP_BELOW_PX = 12
const EDGE_PAD_PX = 8

const keepFocus = (event: MouseEvent) => {
  event.preventDefault()
  event.stopPropagation()
}

function frameBoundsPx(frame: Highlight, cssScale: number) {
  const cos = Math.cos(frame.angle)
  const sin = Math.sin(frame.angle)
  const corners = [
    [frame.x, frame.y],
    [frame.x + frame.width * cos, frame.y + frame.width * sin],
    [frame.x - frame.height * sin, frame.y + frame.height * cos],
    [frame.x + frame.width * cos - frame.height * sin, frame.y + frame.width * sin + frame.height * cos],
  ]
  const xs = corners.map(([cx]) => cx * cssScale)
  const ys = corners.map(([, cy]) => cy * cssScale)
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys),
  }
}

export function TextMiniToolbar({
  pageId,
  pageWidth,
  pageHeight,
  frame,
  cssScale,
}: {
  pageId: string
  pageWidth: number
  pageHeight: number
  frame: Highlight
  cssScale: number
}) {
  const editing = useEditingStore()
  const active = editing.active
  const probe = useTextMatchStore((state) => state.probe)
  const liveSync = useTextMatchStore((state) => state.liveSync)
  const probeMatches = useTextMatchStore((state) => state.probeMatches)
  const populateFromProbe = useTextMatchStore((state) => state.populateFromProbe)
  const enterLiveSync = useTextMatchStore((state) => state.enterLiveSync)
  const startRename = useTextMatchStore((state) => state.startRename)
  const deleteSelected = useTextMatchStore((state) => state.deleteSelected)

  const toolbarRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })

  const session = editing.session()
  const sessionLine = session && !session.origin && session.pageId === pageId ? session.line : null
  const originalText = session && !session.origin && session.pageId === pageId ? session.original : ''

  // Run background match detection ONLY when selecting a new (pageId, line), never on every keystroke.
  useEffect(() => {
    if (sessionLine === null) return
    const timer = setTimeout(() => {
      void probeMatches(pageId, sessionLine, originalText)
    }, 150)
    return () => clearTimeout(timer)
  }, [originalText, pageId, probeMatches, sessionLine])

  const probeHere = session && !session.origin && probe && probe.pageId === pageId && probe.line === session.line ? probe : null
  const matchCount = liveSync ? liveSync.matches.length : (probeHere?.matches.length ?? 0)
  const hasMultiple = matchCount > 1

  const shouldRender = Boolean(active && active.pageId === pageId && session && !session.origin && !liveSync)

  useLayoutEffect(() => {
    if (!shouldRender) return
    const element = toolbarRef.current
    if (!element) return
    const measure = () => {
      const nextWidth = element.offsetWidth
      const nextHeight = element.offsetHeight
      setSize((prev) => (prev.width === nextWidth && prev.height === nextHeight ? prev : { width: nextWidth, height: nextHeight }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [cssScale, hasMultiple, matchCount, pageHeight, pageWidth, shouldRender])

  if (!shouldRender || !active || !session) return null

  const { look } = active
  const pageWidthPx = pageWidth * cssScale
  const pageHeightPx = pageHeight * cssScale
  const box = frameBoundsPx(frame, cssScale)
  const maxWidth = Math.max(120, pageWidthPx - EDGE_PAD_PX * 2)
  const effectiveHeight = size.height || 34
  const effectiveWidth = size.width || 0

  const spaceAbove = box.top - GAP_ABOVE_PX - EDGE_PAD_PX
  const spaceBelow = pageHeightPx - box.bottom - GAP_BELOW_PX - EDGE_PAD_PX
  // Prefer sitting above the edit box (expanding upward via translateY(-100%) so wrapping can never intrude into the text);
  // flip below only when it doesn't fit above and there is more room underneath.
  const placeAbove = spaceAbove >= effectiveHeight || spaceAbove >= spaceBelow
  const top = placeAbove ? box.top - GAP_ABOVE_PX : box.bottom + GAP_BELOW_PX
  const maxLeft = Math.max(EDGE_PAD_PX, pageWidthPx - effectiveWidth - EDGE_PAD_PX)
  const left = effectiveWidth > 0 ? Math.max(EDGE_PAD_PX, Math.min(box.left, maxLeft)) : Math.max(EDGE_PAD_PX, box.left)

  const applyFormat = (style: { bold?: boolean; italic?: boolean; color?: Rgb }) => {
    editing.edit((s) => s.formatted(style))
  }

  const handleSelectAll = () => {
    editing.edit((current) => current.selectAll())
  }

  const handleDeleteAll = async () => {
    if (!probeHere || probeHere.matches.length <= 1) return
    populateFromProbe()
    await deleteSelected()
  }

  return (
    <div
      ref={toolbarRef}
      className="pointer-events-auto absolute z-20 flex flex-wrap items-center gap-1 rounded-md border border-separator bg-surface px-1.5 py-1 shadow-float"
      style={{
        left: `${left}px`,
        top: `${top}px`,
        width: 'max-content',
        maxWidth: `${maxWidth}px`,
        transform: placeAbove ? 'translateY(-100%)' : undefined,
      }}
      role="toolbar"
      aria-label="Text actions"
      data-keeps-edit
      onMouseDown={keepFocus}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        className={`flex size-6 cursor-pointer items-center justify-center rounded text-[12px] font-bold ${look.bold ? 'bg-primary text-white' : 'text-ink-strong hover:bg-hover'}`}
        title="Bold"
        onClick={() => applyFormat({ bold: !look.bold })}
      >
        B
      </button>
      <button
        type="button"
        className={`flex size-6 cursor-pointer items-center justify-center rounded text-[12px] italic ${look.italic ? 'bg-primary text-white' : 'text-ink-strong hover:bg-hover'}`}
        title="Italic"
        onClick={() => applyFormat({ italic: !look.italic })}
      >
        I
      </button>
      <div className="mx-0.5 flex items-center gap-1">
        {QUICK_COLORS.map(({ color, label }) => (
          <button
            key={label}
            type="button"
            title={label}
            className="size-4 cursor-pointer rounded-full border border-field-border"
            style={{ backgroundColor: `rgb(${color.map((p) => Math.round(p * 255)).join(' ')})` }}
            onClick={() => applyFormat({ color })}
          />
        ))}
      </div>

      <span className="mx-0.5 h-4 w-px bg-separator" />

      <button
        type="button"
        className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold text-ink-strong hover:bg-hover"
        onClick={handleSelectAll}
      >
        Select all
      </button>

      {hasMultiple && (
        <>
          <span className="mx-0.5 h-4 w-px bg-separator" />
          <button
            type="button"
            className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold text-ink-strong hover:bg-hover"
            onClick={() => populateFromProbe()}
          >
            Match all ({matchCount})
          </button>
          <button
            type="button"
            className="cursor-pointer rounded bg-primary px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-primary-hover"
            onClick={() => void enterLiveSync()}
          >
            Edit all ({matchCount})
          </button>
          <button
            type="button"
            className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold text-ink-strong hover:bg-hover"
            onClick={() => void startRename()}
          >
            Rename ({matchCount})
          </button>
          <button
            type="button"
            className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-semibold text-negative hover:bg-negative/10"
            onClick={() => void handleDeleteAll()}
          >
            Delete ({matchCount})
          </button>
        </>
      )}
    </div>
  )
}
