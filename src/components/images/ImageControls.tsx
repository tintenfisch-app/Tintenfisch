import { useEffect, useRef, type ChangeEvent } from 'react'
import { PICTURE_TYPES } from '@/components/images/ImageLayer.tsx'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { prepareImportedImage } from '@/services/imageCompressor.ts'
import { useObjectSelectionStore } from '@/stores/objectSelectionStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import { Button } from '@/components/ui/Button.tsx'

export function ImageControls() {
  const images = useImagesStore()
  const loadMatching = useImagesStore((state) => state.loadMatching)
  const { selected, focused, selectedMany, matching, allMatchingSelected, notice } = images
  const { tool } = useWorkspaceStore()
  const picker = useRef<HTMLInputElement>(null)
  const selectedPageId = selected?.pageId ?? null
  const selectedIndex = selected?.index ?? null
  const totalSelected = images.selectedCount()

  useEffect(() => {
    if (selectedPageId !== null && selectedIndex !== null && selectedMany.length <= 1) {
      void loadMatching()
    }
  }, [loadMatching, selectedIndex, selectedMany.length, selectedPageId])

  async function picked(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) {
      const prepared = await prepareImportedImage(file)
      await images.replaceSelected(prepared.pdfBytes)
    }
  }

  const hasMixed = useObjectSelectionStore((state) => state.hasMixedSelection())
  if (tool === 'objects' || hasMixed) return null
  if (tool === 'addImage') return <span className="text-[13px] text-ink-muted">Click where the image goes</span>
  if (totalSelected === 0 && !notice) return null
  const matchCount = matching.length
  const isMulti = totalSelected > 1

  return (
    <div className="flex min-h-10 items-center gap-2" role="group" aria-label="Image">
      {!isMulti && selected && (
        <>
          <Button onClick={() => picker.current?.click()}>Replace image</Button>
          <Button onClick={() => void images.removeSelected()}>Delete image</Button>
          {focused?.pageId === selected.pageId && focused.index === selected.index && (
            <Button look="quiet" onClick={() => void images.focus(null)}>
              Send back
            </Button>
          )}
          {matchCount > 1 && (
            <Button onClick={() => void images.selectAllMatching()}>
              Select all matching ({matchCount})
            </Button>
          )}
          <Button look="quiet" onClick={() => void images.findMatchingWithOptions('samePosition')}>
            Same position
          </Button>
          <Button look="quiet" onClick={() => void images.findMatchingWithOptions('anywhere')}>
            Find anywhere
          </Button>
        </>
      )}
      {isMulti && (
        <>
          <span className="text-[13px] text-ink-muted tabular-nums">
            {totalSelected} {allMatchingSelected ? 'matching ' : ''}images selected
          </span>
          <Button onClick={() => picker.current?.click()}>Replace all {totalSelected}</Button>
          <Button look="danger" onClick={() => void images.removeSelected()}>
            Delete all {totalSelected}
          </Button>
          <Button look="quiet" onClick={() => void images.findMatchingWithOptions('samePosition')}>
            Same position
          </Button>
          <Button look="quiet" onClick={() => void images.findMatchingWithOptions('anywhere')}>
            Find anywhere
          </Button>
          <Button look="quiet" onClick={() => images.clearSelection()}>
            Clear
          </Button>
        </>
      )}
      <input ref={picker} type="file" accept={PICTURE_TYPES} hidden onChange={(event) => void picked(event)} />
      {notice && (
        <span className="text-[13px] text-negative" role="status">
          {notice}
        </span>
      )}
    </div>
  )
}
