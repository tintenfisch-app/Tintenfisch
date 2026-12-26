import { useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react'
import { Icon } from '@/components/ui/Icon.tsx'
import { IconButton } from '@/components/ui/IconButton.tsx'
import { MenuButton, MenuItem } from '@/components/ui/Menu.tsx'
import type { PdfSection } from '@/lib/sections.ts'
import { useSectionsStore } from '@/stores/sectionsStore.ts'

interface SectionDividerProps {
  section: PdfSection
  index: number
  total: number
  top: number
  width: number
  left: number
}

export const SECTION_DIVIDER_HEIGHT = 44
export const COLLAPSED_PLACEHOLDER_HEIGHT = 40

export function SectionDivider({ section, index, total, top, width, left }: SectionDividerProps) {
  const { renameSection, toggleCollapse, moveSection, removeSection, exportSection, enqueueImport } =
    useSectionsStore()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(section.name)
  const beforePicker = useRef<HTMLInputElement>(null)
  const afterPicker = useRef<HTMLInputElement>(null)

  const commitRename = () => {
    setEditing(false)
    if (draft.trim() && draft.trim() !== section.name) {
      renameSection(section.id, draft)
    } else {
      setDraft(section.name)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation()
    if (event.key === 'Enter') commitRename()
    else if (event.key === 'Escape') {
      setDraft(section.name)
      setEditing(false)
    }
  }

  async function handleInsert(position: 'before' | 'after', event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])]
    event.target.value = ''
    if (files.length === 0) return
    const loaded = await Promise.all(
      files.map(async (file) => ({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) })),
    )
    await enqueueImport(loaded, { relativeToSectionId: section.id, position })
  }

  const pageLabel = `${section.pageIds.length} ${section.pageIds.length === 1 ? 'page' : 'pages'}`

  return (
    <div
      className="absolute flex items-center gap-2 rounded-lg border border-menu-border bg-surface px-3 shadow-sm"
      style={{ top, left, width: Math.max(320, width), height: SECTION_DIVIDER_HEIGHT }}
      role="region"
      aria-label={`PDF section ${section.name}`}
    >
      <button
        type="button"
        className="flex size-7 flex-none cursor-pointer items-center justify-center rounded text-ink-muted hover:bg-canvas hover:text-ink-strong"
        aria-label={section.collapsed ? `Expand ${section.name}` : `Collapse ${section.name}`}
        aria-expanded={!section.collapsed}
        onClick={() => toggleCollapse(section.id)}
      >
        <Icon name={section.collapsed ? 'chevron-right' : 'chevron-down'} className="size-4" />
      </button>

      <Icon name="file-text" className="size-4 flex-none text-accent-ink" />

      {editing ? (
        <input
          type="text"
          value={draft}
          autoFocus
          aria-label="Section filename"
          className="min-w-0 flex-1 rounded border border-selection bg-canvas px-1.5 py-0.5 text-sm font-bold text-ink-strong outline-none"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitRename}
          onKeyDown={onKeyDown}
        />
      ) : (
        <button
          type="button"
          className="min-w-0 truncate cursor-pointer text-left text-sm font-bold text-ink-strong hover:underline"
          title="Click to rename for export"
          onClick={() => {
            setDraft(section.name)
            setEditing(true)
          }}
        >
          {section.name}
        </button>
      )}

      <span className="flex-none rounded bg-canvas px-2 py-0.5 text-xs font-medium text-ink-muted tabular-nums">
        {pageLabel}
      </span>

      {section.hasSignedFields && (
        <span
          className="flex-none rounded border border-separator bg-canvas px-1.5 py-0.5 text-[11px] font-medium text-ink-muted"
          title="Digitally signed PDF — merging/editing invalidates signatures"
        >
          Signed
        </span>
      )}

      <div className="ml-auto flex flex-none items-center gap-0.5">
        <IconButton
          icon="chevron-up"
          label="Move PDF up"
          disabled={index === 0}
          onClick={() => void moveSection(section.id, 'up')}
        />
        <IconButton
          icon="chevron-down"
          label="Move PDF down"
          disabled={index >= total - 1}
          onClick={() => void moveSection(section.id, 'down')}
        />
        <IconButton
          icon="download"
          label={`Export ${section.name}`}
          onClick={() => void exportSection(section.id)}
        />
        <MenuButton icon="more" label={`Actions for ${section.name}`} opens="below">
          {(close) => (
            <>
              <MenuItem
                onClick={() => {
                  setDraft(section.name)
                  setEditing(true)
                  close()
                }}
              >
                <Icon name="edit" />
                Rename section
              </MenuItem>
              <MenuItem
                onClick={() => {
                  beforePicker.current?.click()
                  close()
                }}
              >
                <Icon name="import" />
                Insert PDF before…
              </MenuItem>
              <MenuItem
                onClick={() => {
                  afterPicker.current?.click()
                  close()
                }}
              >
                <Icon name="import" />
                Insert PDF after…
              </MenuItem>
              <MenuItem
                onClick={() => {
                  void exportSection(section.id, { includeHistory: true })
                  close()
                }}
              >
                <Icon name="export" />
                Export this PDF
              </MenuItem>
              <MenuItem
                onClick={() => {
                  void removeSection(section.id)
                  close()
                }}
              >
                <Icon name="delete" />
                Remove PDF
              </MenuItem>
            </>
          )}
        </MenuButton>
      </div>

      <input ref={beforePicker} type="file" accept="application/pdf" multiple onChange={(e) => void handleInsert('before', e)} hidden />
      <input ref={afterPicker} type="file" accept="application/pdf" multiple onChange={(e) => void handleInsert('after', e)} hidden />
    </div>
  )
}
