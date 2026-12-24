import { useEffect, useRef, type ChangeEvent } from 'react'
import { PICTURE_TYPES } from '@/components/images/ImageLayer.tsx'
import { useImagesStore } from '@/stores/imagesStore.ts'
import { useWorkspaceStore } from '@/stores/workspaceStore.ts'
import { Button } from '@/components/ui/Button.tsx'

export function ImageControls() {
  const images = useImagesStore()
  const loadMatching = useImagesStore((state) => state.loadMatching)
  const { selected, matching, allMatchingSelected, notice } = images
  const { tool } = useWorkspaceStore()
  const picker = useRef<HTMLInputElement>(null)
  const selectedPageId = selected?.pageId ?? null
  const selectedIndex = selected?.index ?? null

  useEffect(() => {
    if (selectedPageId !== null && selectedIndex !== null) {
      void loadMatching()
    }
  }, [loadMatching, selectedPageId, selectedIndex])

  async function picked(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) await images.replaceSelected(new Uint8Array(await file.arrayBuffer()))
  }

  if (tool === 'addImage') return <span className="text-[13px] text-ink-muted">Click where the image goes</span>
  if (!selected && !notice) return null
  const matchCount = matching.length
  return (
    <div className="flex min-h-10 items-center gap-2" role="group" aria-label="Image">
      {selected && !allMatchingSelected && (
        <>
          <Button onClick={() => picker.current?.click()}>
            Replace image
          </Button>
          <Button onClick={() => void images.removeSelected()}>
            Delete image
          </Button>
          {matchCount > 1 && (
            <Button onClick={() => void images.selectAllMatching()}>
              Select all matching ({matchCount})
            </Button>
          )}
          <input ref={picker} type="file" accept={PICTURE_TYPES} hidden onChange={(event) => void picked(event)} />
        </>
      )}
      {selected && allMatchingSelected && matchCount > 1 && (
        <>
          <span className="text-[13px] text-ink-muted">{matchCount} matching images selected</span>
          <Button onClick={() => void images.removeAllMatching()}>
            Delete all {matchCount}
          </Button>
          <Button onClick={() => images.selectSingle()}>
            Keep only this one
          </Button>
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
