import type { MouseEvent } from 'react'
import { useEditingStore } from '@/stores/editingStore.ts'
import { useTextMatchStore } from '@/stores/textMatchStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import type { Rgb } from '@/types/protocol.ts'

const QUICK_COLORS: { color: Rgb; label: string }[] = [
  { color: [0, 0, 0], label: 'Black' },
  { color: [0.8, 0.1, 0.1], label: 'Red' },
  { color: [0.1, 0.3, 0.8], label: 'Blue' },
  { color: [0.1, 0.55, 0.2], label: 'Green' },
]

const keepFocus = (event: MouseEvent) => {
  event.preventDefault()
  event.stopPropagation()
}

/**
 * Viewport-pinned bar shown during Edit all (liveSync) or whenever multiple text matches
 * are active, so the <- 1/N -> match jumper and Apply/Cancel never scroll off screen.
 */
export function LiveSyncBar() {
  const tool = useWorkspaceStore((state) => state.tool)
  const liveSync = useTextMatchStore((state) => state.liveSync)
  const matches = useTextMatchStore((state) => state.matches)
  const source = useTextMatchStore((state) => state.source)
  const currentMatchIndex = useTextMatchStore((state) => state.currentMatchIndex)
  const jumpToMatch = useTextMatchStore((state) => state.jumpToMatch)
  const updateLiveSync = useTextMatchStore((state) => state.updateLiveSync)
  const commitLiveSync = useTextMatchStore((state) => state.commitLiveSync)
  const cancelLiveSync = useTextMatchStore((state) => state.cancelLiveSync)

  if (tool !== 'edit') return null
  const list = liveSync?.matches ?? (source ? matches : [])
  if (!liveSync && list.length <= 1) return null

  const total = list.length
  const shownIndex = total > 0 ? Math.min(currentMatchIndex, total - 1) + 1 : 0

  const applyLiveFormat = (style: { bold?: boolean; italic?: boolean; color?: Rgb }) => {
    const editing = useEditingStore.getState()
    const session = editing.session()
    if (session && !session.origin) {
      // Keep the active box and all matched boxes consistent while preserving the exact caret.
      editing.edit((current) =>
        current.selection ? current.formatted(style) : current.selectAll().formatted(style).moveTo(current.caret),
      )
    }
    updateLiveSync({ style })
  }

  return (
    <div
      className="flex min-h-10 items-center gap-2"
      role="toolbar"
      aria-label={liveSync ? 'Edit all matches' : 'Match navigation'}
      data-keeps-edit
      onMouseDown={keepFocus}
    >
      <span className="text-[12px] font-semibold text-primary">
        {liveSync ? `Editing ${total} matches` : `${total} matches`}
      </span>

      <div className="flex items-center gap-0.5 text-[12px] tabular-nums">
        <button
          type="button"
          className="cursor-pointer rounded px-1.5 py-0.5 font-semibold text-ink-strong hover:bg-hover"
          aria-label="Previous match"
          onClick={() => jumpToMatch(-1)}
        >
          ←
        </button>
        <span className="px-1 text-ink-muted">
          {shownIndex} / {total}
        </span>
        <button
          type="button"
          className="cursor-pointer rounded px-1.5 py-0.5 font-semibold text-ink-strong hover:bg-hover"
          aria-label="Next match"
          onClick={() => jumpToMatch(1)}
        >
          →
        </button>
      </div>

      {liveSync && (
        <>
          <span className="h-4 w-px bg-separator" />
          <button
            type="button"
            className={`flex size-6 cursor-pointer items-center justify-center rounded text-[12px] font-bold ${liveSync.style?.bold ? 'bg-primary text-white' : 'text-ink-strong hover:bg-hover'}`}
            title="Bold all matches"
            onClick={() => applyLiveFormat({ bold: !liveSync.style?.bold })}
          >
            B
          </button>
          <button
            type="button"
            className={`flex size-6 cursor-pointer items-center justify-center rounded text-[12px] italic ${liveSync.style?.italic ? 'bg-primary text-white' : 'text-ink-strong hover:bg-hover'}`}
            title="Italic all matches"
            onClick={() => applyLiveFormat({ italic: !liveSync.style?.italic })}
          >
            I
          </button>
          <div className="flex items-center gap-1">
            {QUICK_COLORS.map(({ color, label }) => (
              <button
                key={label}
                type="button"
                title={`Color all ${label}`}
                className="size-4 cursor-pointer rounded-full border border-field-border"
                style={{ backgroundColor: `rgb(${color.map((p) => Math.round(p * 255)).join(' ')})` }}
                onClick={() => applyLiveFormat({ color })}
              />
            ))}
          </div>
          <span className="h-4 w-px bg-separator" />
          <button
            type="button"
            className="cursor-pointer rounded bg-primary px-2.5 py-1 text-[12px] font-semibold text-white hover:bg-primary-hover"
            onClick={() => void commitLiveSync()}
          >
            Apply all
          </button>
          <button
            type="button"
            className="cursor-pointer rounded px-2 py-1 text-[12px] font-semibold text-ink-strong hover:bg-hover"
            onClick={() => void cancelLiveSync()}
          >
            Cancel
          </button>
        </>
      )}
    </div>
  )
}
