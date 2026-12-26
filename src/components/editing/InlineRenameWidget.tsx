import { useEffect, useRef } from 'react'
import { useTextMatchStore } from '@/stores/textMatchStore.ts'

export function InlineRenameWidget({ pageId, cssScale }: { pageId: string; cssScale: number }) {
  const renaming = useTextMatchStore((state) => state.renaming)
  const setRenameValue = useTextMatchStore((state) => state.setRenameValue)
  const setRenameMode = useTextMatchStore((state) => state.setRenameMode)
  const commitRename = useTextMatchStore((state) => state.commitRename)
  const cancelRename = useTextMatchStore((state) => state.cancelRename)
  const inputRef = useRef<HTMLInputElement>(null)

  const openHere = renaming?.pageId === pageId
  useEffect(() => {
    if (openHere && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [openHere])

  if (!renaming || renaming.pageId !== pageId) return null
  const left = renaming.frame.x * cssScale
  const top = Math.max(4, renaming.frame.y * cssScale - 64)
  const count = renaming.matches.length

  return (
    <div
      className="pointer-events-auto absolute z-30 flex min-w-[260px] flex-col gap-1.5 rounded-md border border-selection bg-surface p-2 shadow-float"
      style={{ left: `${left}px`, top: `${top}px` }}
      role="dialog"
      aria-label="Rename text across pages"
      data-keeps-edit
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-semibold text-ink-strong">
          Rename ({count} {count === 1 ? 'match' : 'matches'})
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-semibold ${renaming.mode === 'exact' ? 'bg-primary text-white' : 'bg-hover text-ink-strong'}`}
            onClick={() => void setRenameMode('exact')}
          >
            Exact
          </button>
          <button
            type="button"
            className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-semibold ${renaming.mode === 'pattern' ? 'bg-primary text-white' : 'bg-hover text-ink-strong'}`}
            onClick={() => void setRenameMode('pattern')}
          >
            Pattern #
          </button>
        </div>
      </div>
      <input
        ref={inputRef}
        type="text"
        className="w-full rounded border border-field-border bg-white px-2 py-1 text-[13px] text-ink-strong focus-visible:outline-2 focus-visible:outline-selection"
        value={renaming.value}
        aria-label="New text"
        onChange={(event) => setRenameValue(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter') {
            event.preventDefault()
            void commitRename()
          } else if (event.key === 'Escape') {
            event.preventDefault()
            cancelRename()
          }
        }}
      />
      <span className="text-[10px] text-ink-muted">Enter to rename all • Esc to cancel</span>
    </div>
  )
}
